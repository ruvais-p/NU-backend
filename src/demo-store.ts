import {leadStore} from './leads.ts';
import {DatabaseSync} from 'node:sqlite';
import {cretaDetail} from './detail.ts';
import {cars} from './inventory.ts';
export function demoStore(path:string) {
 const db=new DatabaseSync(path);
 {
   const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='Vehicle'").get();
   if(!tables)db.exec('CREATE TABLE Vehicle(id TEXT PRIMARY KEY, record TEXT NOT NULL)');
   const seed=db.prepare('INSERT INTO Vehicle(id,record) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record');
   if(!tables)for(const car of cars)seed.run(car.id,JSON.stringify(car));
 }
 db.exec('CREATE TABLE IF NOT EXISTS wishlist(phone TEXT, vehicle TEXT, PRIMARY KEY(phone,vehicle))');
 db.exec('PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS VehicleDetail(vehicleId TEXT PRIMARY KEY REFERENCES Vehicle(id) ON DELETE CASCADE, content TEXT NOT NULL); CREATE TABLE IF NOT EXISTS VehicleEnquiry(vehicleId TEXT REFERENCES Vehicle(id) ON DELETE CASCADE, kind TEXT, phone TEXT, createdAt TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(vehicleId,kind,phone))');
 if(db.prepare('SELECT id FROM Vehicle WHERE id=?').get('nu-demo-1'))db.prepare('INSERT OR IGNORE INTO VehicleDetail VALUES(?,?)').run('nu-demo-1',JSON.stringify(cretaDetail));
 return {
   detail(id:string){const row=db.prepare('SELECT content FROM VehicleDetail WHERE vehicleId=?').get(id);return row?JSON.parse(row.content):{};},
   enquire(id:string,kind:string,phone:string){db.prepare('INSERT OR IGNORE INTO VehicleEnquiry(vehicleId,kind,phone) VALUES(?,?,?)').run(id,kind,phone);},
   db,
   leads:leadStore(db),
   list:()=>db.prepare('SELECT record FROM Vehicle ORDER BY rowid').all().map(row=>JSON.parse(row.record)),
   get(id:string){const row=db.prepare('SELECT record FROM Vehicle WHERE id=?').get(id);return row && JSON.parse(row.record);},
   saved(phone:string){return db.prepare('SELECT record FROM Vehicle JOIN wishlist ON vehicle=id WHERE phone=?').all(phone).map(row=>JSON.parse(row.record));},
   setSaved(phone:string,id:string,save:boolean){
     db.prepare(save?'INSERT OR IGNORE INTO wishlist(phone,vehicle) VALUES(?,?)':'DELETE FROM wishlist WHERE phone=? AND vehicle=?').run(phone,id);
   }
 };
}
