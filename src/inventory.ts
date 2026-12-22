export const topBrands = 'Tata|Hyundai|Maruti Suzuki|Renault|Honda|Volkswagen|Nissan|Datsun|Mahindra|Skoda|Ford|Toyota|Kia|MG Motors'.split('|');
export const otherBrands = 'Audi|BMW|BYD|Chevrolet|Citroen|Fiat|Force Motors|Isuzu|Jaguar|Jeep|Land Rover|Lexus|Mercedes-Benz|Mini|Mitsubishi|Porsche|Ssangyong|Volvo'.split('|');
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/-$/,'');
export const safety = ['Airbags','Fog lamp','Hill hold control','4+ safety rating'];
export const features = ['Sunroof','Wireless phone charging','Air quality filter','Touchscreen infotainment','Apple CarPlay / Android Auto','Parking sensors','Rear camera','360 degree view camera','Push start','Cruise control','Adjustable seat height','Power windows'];
export const years = [2024,2022,2020,2018,2016,2014,2012,2010];
export const distances = [30000,50000,75000,100000,125000,150000];
export const transmissions = {Automatic:['AMT','CVT','TC','DCT'],Manual:['iMT','Regular manual']};
export const guides: Record<string,string> = {AMT:'Automated manual transmission',CVT:'Continuously variable transmission',TC:'Torque converter',DCT:'Dual-clutch transmission',iMT:'Intelligent manual transmission'};
export const money = (n:number) => '₹'+n.toLocaleString('en-IN');
type Row = [string,string,string,number,number,number,string,string,string,string,string,number,string,number,string,boolean];
const rows: Row[] = [
 ['Hyundai','Creta','SX (O)',2022,1345000,24800,'Petrol','SUV','CVT','White','KL',5,'Kochi',1,'In stock',false],
 ['Honda','City','ZX',2021,1120000,31200,'Petrol','Sedan','CVT','Silver','HR',5,'Bengaluru',2,'In stock',false],
 ['Maruti Suzuki','Baleno','Alpha',2023,815000,14500,'Petrol','Hatchback','Regular manual','Blue','KL',5,'Kochi',1,'Booked',true],
 ['Tata','Nexon','XZ+',2022,1065000,28100,'Diesel','SUV','AMT','Red','DL',5,'Delhi NCR',1,'In stock',false],
 ['Renault','Kwid','RXT',2018,300000,50000,'Petrol','Hatchback','Regular manual','Red','KL',5,'Kochi',2,'In stock',false],
 ['Hyundai','Grand i10','Sportz',2016,300001,75000,'Petrol','Hatchback','Regular manual','White','KL',5,'Kochi',3,'In stock',false],
 ['Hyundai','Creta','SX',2020,890000,62000,'Diesel','SUV','TC','Grey','HR',5,'Bengaluru',2,'Upcoming',true],
 ['Toyota','Innova Hycross','ZX',2024,2690000,18000,'Hybrid','MUV','CVT','Silver','KL',7,'Kochi',1,'Booked',false],
 ['Tata','Nexon EV','Empowered',2024,1580000,22000,'Electric','SUV','Automatic','White','DL',5,'Delhi NCR',1,'Upcoming',true],
 ['Maruti Suzuki','Ertiga','VXi',2019,690000,101000,'CNG','MUV','Regular manual','Grey','DL',7,'Delhi NCR',2,'In stock',false],
 ['Kia','Sonet','HTK+',2022,845000,35000,'Petrol','SUV','iMT','Blue','KL',5,'Kochi',1,'In stock',false],
 ['Volkswagen','Virtus','GT',2023,1490000,29000,'Petrol','Sedan','DCT','Red','HR',5,'Bengaluru',1,'In stock',false],
 // Extra demo inventory deliberately covers varied filter combinations.
 ['Hyundai','Venue','SX Turbo',2024,1240000,9200,'Petrol','SUV','DCT','Blue','KA',5,'Bengaluru',1,'In stock',false],
 ['Honda','Amaze','VX CVT',2020,720000,54800,'Diesel','Sedan','CVT','Grey','MH',5,'Mumbai',2,'Booked',false],
 ['Maruti Suzuki','Swift','ZXi AMT',2021,640000,41200,'CNG','Hatchback','AMT','Silver','DL',5,'Delhi NCR',1,'Upcoming',true],
 ['Tata','Punch','Accomplished',2023,780000,19500,'Petrol','SUV','AMT','White','TS',5,'Hyderabad',1,'In stock',false],
 ['Renault','Triber','RXZ',2019,560000,68500,'Petrol','MUV','Regular manual','Brown','TN',7,'Chennai',2,'Waitlist open',true],
 ['Toyota','Fortuner','4x2 AT',2021,3280000,44500,'Diesel','SUV','TC','Black','KA',7,'Bengaluru',1,'In stock',false],
 ['Kia','Seltos','HTX IVT',2022,1390000,33700,'Petrol','SUV','CVT','Green','MH',5,'Pune',2,'Booked',false],
 ['Volkswagen','Taigun','Highline',2023,1180000,26400,'Petrol','SUV','DCT','Blue','TS',5,'Hyderabad',1,'In stock',false],
 ['Mahindra','XUV700','AX5',2022,1890000,38900,'Diesel','SUV','TC','White','KA',7,'Bengaluru',1,'Upcoming',true],
 ['Skoda','Kushaq','Style',2021,1090000,57200,'Petrol','SUV','DCT','Red','MH',5,'Mumbai',2,'In stock',false],
 ['Nissan','Magnite','XV Premium',2021,610000,61000,'Petrol','SUV','CVT','Orange','KL',5,'Kochi',2,'In stock',false],
 ['Ford','EcoSport','Titanium',2018,490000,89500,'Diesel','SUV','Regular manual','Grey','TN',5,'Chennai',3,'Booked',false],
 ['MG Motors','Hector','Sharp',2020,1420000,73500,'Hybrid','SUV','DCT','White','TS',5,'Hyderabad',1,'In stock',false],
 ['Maruti Suzuki','Brezza','ZDi+',2017,520000,112000,'Diesel','SUV','Regular manual','Brown','MH',5,'Pune',3,'In stock',false],
 ['Honda','City','V CVT',2024,1670000,7500,'Hybrid','Sedan','CVT','Blue','KA',5,'Bengaluru',1,'Waitlist open',true],
 ['Tata','Nexon EV','Fearless+',2023,1320000,22400,'Electric','SUV','Automatic','Green','DL',5,'Delhi NCR',1,'In stock',false],
 ['Toyota','Innova Hycross','VX Hybrid',2023,2440000,30100,'Hybrid','MUV','CVT','Black','TN',7,'Chennai',1,'Upcoming',false],
 ['Maruti Suzuki','Ertiga','VXi CNG',2020,760000,84000,'CNG','MUV','Regular manual','Silver','MH',7,'Mumbai',2,'In stock',false],
 ['Hyundai','Grand i10','Nios Sportz',2019,470000,66000,'Petrol','Hatchback','AMT','Red','KL',5,'Kochi',2,'Booked',false],
 ['Kia','Carens','Prestige',2023,1360000,17900,'Diesel','MUV','iMT','Brown','TS',7,'Hyderabad',1,'In stock',false],
 ['Mahindra','Thar','LX 4WD',2021,1350000,49000,'Diesel','SUV','TC','Black','DL',4,'Delhi NCR',2,'Upcoming',true],
 ['Renault','Kiger','RXZ Turbo',2022,820000,28000,'Petrol','SUV','CVT','Orange','KA',5,'Bengaluru',1,'In stock',false],
 ['Datsun','Redi-GO','T',2016,230000,126000,'Petrol','Hatchback','Regular manual','Yellow','KL',5,'Kochi',3,'Booked',false],
 ['BMW','3 Series','330i Sport',2020,3190000,36000,'Petrol','Sedan','Automatic','Black','MH',5,'Mumbai',1,'In stock',false],
 ['Audi','Q3','Premium Plus',2019,2850000,52000,'Diesel','SUV','DCT','Grey','KA',5,'Bengaluru',2,'Waitlist open',true],
 ['BYD','Atto 3','Dynamic',2024,2450000,6800,'Electric','SUV','Automatic','Blue','TS',5,'Hyderabad',1,'In stock',false],
 ['Jeep','Compass','Longitude',2018,1050000,97000,'Diesel','SUV','Regular manual','Green','MH',5,'Pune',2,'Upcoming',false],
 ['Mercedes-Benz','C-Class','C 200',2022,3650000,18400,'Petrol','Sedan','Automatic','Silver','DL',5,'Delhi NCR',1,'In stock',false],
 ['Mini','Cooper','S',2021,2680000,25300,'Petrol','Hatchback','DCT','Yellow','TN',4,'Chennai',1,'Booked',false]
];
export const cars = rows.map(([make,model,variant,year,price,km,fuel,bodyType,gear,color,rto,seats,city,owner,status,waitlist],i) => ({
 id:'nu-demo-'+(i+1),make,model,variant,year,price,km,fuel,bodyType,gear,color,rto,seats,city,owner,status,waitlist,
 family: gear==='iMT'||gear==='Regular manual'?'Manual':'Automatic',
 equipment:i===0?[safety[0],...features]:[...safety.slice(0,i%5),...features.filter((_,j)=>(i+j)%3!==0)]
}));
export const maxPrice = Math.ceil(Math.max(...cars.map(c=>c.price))/100000)*100000;
export const groups: Record<string,[string,string[]]> = {
 fuel:['Fuel type',['Petrol','Diesel','CNG','Electric','Hybrid']], bodyType:['Body type',['Hatchback','Sedan','SUV','MUV']],
 color:['Colour',[...new Set(cars.map(c=>c.color))]], safety:['Safety',safety], feature:['Features',features],
 seats:['Seats',['4 seater','5 seater','6+ seater']],rto:['RTO',[...new Set(cars.map(c=>c.rto))]],owner:['Owner',['1st owner','2nd owner','3rd owner']],
 availability:['Availability',['In stock','Booked','Upcoming','Waitlist open','Sold']],city:['City',[...new Set(cars.map(c=>c.city))]]
};
export function matches(c:typeof cars[number], p:URLSearchParams,ownerLabel=groups.owner[1][c.owner-1]||"",seatLabel=c.seats<=4?"4 seater":c.seats>=6?"6+ seater":"5 seater") {
 const has = (key:string,...values:string[]) => !p.has(key)||values.some(v=>p.getAll(key).includes(slug(v)));
 const makes=p.getAll('make'), models=p.getAll('model');
 return (!(makes.length||models.length)||makes.includes(slug(c.make))||models.includes(slug(c.make+' '+c.model)))
 && c.price>=Number(p.get('minPrice')||0) && c.price<=Number(p.get('maxPrice')||Infinity)
 && c.km<=Number(p.get('maxKm')||Infinity) && c.year>=Number(p.get('year')||0)
 && has('gear',c.gear,c.family) && has('fuel',c.fuel) && has('bodyType',c.bodyType) && has('color',c.color)
 && has('rto',c.rto) && has('city',c.city?.trim() ?? '') && has('owner',ownerLabel) && has('seats',seatLabel)
 && has('availability',c.status,...(c.waitlist?['Waitlist open']:[]))
 && [...p.getAll('safety'),...p.getAll('feature')].every(v=>c.equipment.some(e=>slug(e)===v))
 && (p.get('q')||'').toLowerCase().trim().split(/\s+/).every(t=>[c.year,c.make,c.model,c.variant].join(' ').toLowerCase().includes(t));
}
