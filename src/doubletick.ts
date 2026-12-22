import {createHash, randomUUID, timingSafeEqual} from 'node:crypto';

export async function sendTemplate(apiKey:string, message:object){
  const response=await fetch('https://public.doubletick.io/whatsapp/message/template',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{Authorization:apiKey,'Content-Type':'application/json'},
    body:JSON.stringify({messages:[message]}),
  });
  if(!response.ok)throw new Error('DoubleTick returned HTTP '+response.status);
}

const templates={
  registration:'DOUBLETICK_REGISTRATION_TEMPLATE',
  booking:'DOUBLETICK_BOOKING_TEMPLATE',
  test_drive:'DOUBLETICK_TEST_DRIVE_TEMPLATE',
  bid:'DOUBLETICK_BID_TEMPLATE',
};

export function doubleTickNotifications(db){
  db.exec(`CREATE TABLE IF NOT EXISTS whatsapp_queue (
    id text PRIMARY KEY, phone text NOT NULL, template text NOT NULL, language text NOT NULL,
    parameters text NOT NULL, due bigint, attempts integer NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS whatsapp_due ON whatsapp_queue(due);
    CREATE TABLE IF NOT EXISTS whatsapp_receipts (
    fingerprint text PRIMARY KEY, event text, message_id text, status text, received_at text NOT NULL)`);
  function record(kind:keyof typeof templates, phone:string, parameters:string[], write:()=>boolean){
    const template=process.env[templates[kind]]?.trim();
    db.exec('BEGIN IMMEDIATE');
    try {
      if(write() && template){
        db.prepare('INSERT INTO whatsapp_queue(id,phone,template,language,parameters,due) VALUES(?,?,?,?,?,?)')
          .run(randomUUID(),phone,template,process.env.DOUBLETICK_MESSAGE_LANGUAGE||'en',JSON.stringify(parameters),Date.now());
      }
      db.exec('COMMIT');
    } catch(error){db.exec('ROLLBACK');throw error;}
  }
  async function flush(){
    const key=process.env.DOUBLETICK_API_KEY, from=process.env.DOUBLETICK_FROM;
    if(!key || !from)return;
    const now=Date.now();
    const row=db.prepare(`UPDATE whatsapp_queue SET due=?, attempts=attempts+1 WHERE id=(
      SELECT id FROM whatsapp_queue WHERE due<=? ORDER BY due,id LIMIT 1
    ) AND due<=? RETURNING *`).get(now+60000,now,now);
    if(!row)return;
    const placeholders=JSON.parse(row.parameters);
    try {
      await sendTemplate(key,{messageId:row.id,from,to:row.phone,content:{
        templateName:row.template,language:row.language,
        ...(placeholders.length ? {templateData:{body:{placeholders}}} : {}),
      }});
    } catch {
      const retry=row.attempts<8 ? Date.now()+Math.min(3600000,30000*2**row.attempts) : null;
      db.prepare('UPDATE whatsapp_queue SET due=? WHERE id=? AND attempts=?').run(retry,row.id,row.attempts);
      console.warn('DoubleTick confirmation send failed',row.id);
      return;
    }
    db.prepare('DELETE FROM whatsapp_queue WHERE id=? AND attempts=?').run(row.id,row.attempts);
  }
  function receive(headers:Headers,body){
    const secret=process.env.DOUBLETICK_WEBHOOK_SECRET;
    const provided=Buffer.from(headers.get('authorization')||'');
    const expected=Buffer.from('Bearer '+secret);
    if(!secret || provided.length!==expected.length || !timingSafeEqual(provided,expected))return false;
    const data=body.data ?? body;
    const field=(value)=>typeof value==='string'?value.slice(0,256):null;
    const event=field(body.eventType ?? body.event ?? headers.get('x-doubletick-event')) ??
      (data.statusTimestamp ? 'MESSAGE_STATUS_UPDATE' : null);
    const fingerprint=createHash('sha256').update(JSON.stringify([event,body])).digest('hex');
    db.prepare(`INSERT INTO whatsapp_receipts(fingerprint,event,message_id,status,received_at)
      VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING`).run(fingerprint,event,field(data.messageId??data.dtMessageId),field(data.status),new Date().toISOString());
    return true;
  }
  return {record,flush,receive};
}
