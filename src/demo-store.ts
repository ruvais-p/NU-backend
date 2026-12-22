import {leadStore,vehicleTitle} from './leads.ts';
import {DatabaseSync} from 'node:sqlite';
import {cretaDetail} from './detail.ts';
import {cars} from './inventory.ts';
export function demoStore(path:string, seedInventory=true) {
 const db=new DatabaseSync(path);
 {
   const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='Vehicle'").get();
   if(!tables)db.exec('CREATE TABLE Vehicle(id TEXT PRIMARY KEY, record TEXT NOT NULL)');
   const seed=db.prepare('INSERT INTO Vehicle(id,record) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record');
   if(seedInventory&&!tables)for(const car of cars)seed.run(car.id,JSON.stringify(car));
 }
 db.exec('CREATE TABLE IF NOT EXISTS wishlist(phone TEXT, vehicle TEXT, PRIMARY KEY(phone,vehicle))');
 db.exec('PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS VehicleDetail(vehicleId TEXT PRIMARY KEY REFERENCES Vehicle(id) ON DELETE CASCADE, content TEXT NOT NULL); CREATE TABLE IF NOT EXISTS VehicleEnquiry(vehicleId TEXT REFERENCES Vehicle(id) ON DELETE CASCADE, kind TEXT, phone TEXT, createdAt TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(vehicleId,kind,phone))');
 if(!db.prepare("SELECT 1 FROM pragma_table_info('VehicleEnquiry') WHERE name='name'").get())
   db.exec('ALTER TABLE VehicleEnquiry ADD COLUMN name TEXT');
 if(seedInventory&&db.prepare('SELECT id FROM Vehicle WHERE id=?').get('nu-demo-1'))db.prepare('INSERT INTO VehicleDetail VALUES(?,?) ON CONFLICT DO NOTHING').run('nu-demo-1',JSON.stringify(cretaDetail));
 return catalogueStore(db);
}

export function catalogueStore(db) {
 return {
   detailsFor(cars) {
     const ids = cars.map(car => car.id);
     if (!ids.length) return new Map();
     const placeholders = ids.map(() => '?').join(',');
     const rows = db.prepare(`SELECT vehicleId, content FROM VehicleDetail WHERE vehicleId IN (${placeholders})`).all(...ids);
     return new Map(rows.map(row => [row.vehicleId, JSON.parse(row.content)]));
   },
   detail(id:string){const row=db.prepare('SELECT content FROM VehicleDetail WHERE vehicleId=?').get(id);return row?JSON.parse(row.content):{};},
   enquire(id:string,kind:string,phone:string,name:string|null=null){
     return db.prepare('INSERT INTO VehicleEnquiry(vehicleId,kind,phone,name) VALUES(?,?,?,?) ON CONFLICT DO NOTHING').run(id,kind,phone,name).changes > 0;
   },
   enquiries(){
     const rows=db.prepare(`SELECT e.vehicleId,e.kind,e.phone,e.name,v.record,
       EXISTS(SELECT 1 FROM Lead l WHERE l.phone=e.phone AND l.lastVerifiedAt IS NOT NULL) AS verified,
       strftime('%Y-%m-%dT%H:%M:%SZ',e.createdAt) AS createdAt
       FROM VehicleEnquiry e JOIN Vehicle v ON v.id=e.vehicleId
       ORDER BY e.createdAt DESC,e.rowid DESC`).all();
     return {items:rows.map(({record,...row})=>({...row,vehicleTitle:vehicleTitle(JSON.parse(record))}))};
   },
   db,
   leads:leadStore(db),
   list:()=>db.prepare('SELECT record FROM Vehicle ORDER BY rowid').all().map(row=>JSON.parse(row.record)),
   get(id:string){const row=db.prepare('SELECT record FROM Vehicle WHERE id=?').get(id);return row && JSON.parse(row.record);},
   bookings(phone:string) {
     return db.prepare(`SELECT v.record, strftime('%Y-%m-%dT%H:%M:%SZ',e.createdAt) AS requestedAt
       FROM VehicleEnquiry e JOIN Vehicle v ON v.id=e.vehicleId
       WHERE e.phone=? AND e.kind='Booking'
       ORDER BY e.createdAt DESC, e.rowid DESC`).all(phone)
       .map(({record,requestedAt})=>({car:JSON.parse(record),requestedAt}));
   },
   saved(phone:string){return db.prepare('SELECT record FROM Vehicle JOIN wishlist ON vehicle=id WHERE phone=?').all(phone).map(row=>JSON.parse(row.record));},
   setSaved(phone:string,id:string,save:boolean){
     db.prepare(save?'INSERT INTO wishlist(phone,vehicle) VALUES(?,?) ON CONFLICT DO NOTHING':'DELETE FROM wishlist WHERE phone=? AND vehicle=?').run(phone,id);
   }
 };
}
