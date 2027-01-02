/**
 * Entry preview and assignment share the same rules. Readers use saved
 * contributions or the original scalar credit for older records.
 */

const ABSENCE=new Set(['Day Off','Sick Leave','Annual Leave','Other Leave']);
const GROUND=['Ground Training','Office Duty','Management','Other Duty'];

function roleBox(){return {basis:'',fixed:''}}
function dutyBox(){return {basis:'',percent:'',fixed:''}}
function emptyCompanyNight(){
  return {
    enabled:false,
    percent:'',
    from:'',
    to:'',
    applicationRule:'',
    includeReturnSector:false,
    scope:'',
    countries:'',
    airports:'',
    tzRef:'utcOffset',
    utcOffset:0
  };
}

function emptyCreditHoursSettings(){
  return {
    flight:{basis:'',usePercent:false,percent:100,rounding:false,direction:'',minutes:''},
    companyNight:emptyCompanyNight(),
    additional:{enabled:false,percent:'',scope:'',countries:'',airports:'',timeRestriction:false,from:'',until:''},
    simulator:{pilot:roleBox(),instructor:roleBox(),examiner:roleBox()},
    positioning:{basis:'',rounding:false,direction:'',minutes:'',fixed:''},
    standby:{home:dutyBox(),airport:dutyBox()},
    ground:Object.fromEntries(GROUND.map(name=>[name,dutyBox()]))
  };
}

function mergeBox(base,raw){
  const out={...base};
  if(!raw||typeof raw!=='object')return out;
  for(const key of Object.keys(base))if(Object.prototype.hasOwnProperty.call(raw,key))out[key]=raw[key];
  return out;
}

function migrateCompanyNight(raw){
  const base=emptyCompanyNight();
  if(raw?.companyNight&&typeof raw.companyNight==='object')return mergeBox(base,raw.companyNight);
  const extra=raw?.additional;
  if(!extra||typeof extra!=='object')return base;
  return mergeBox(base,{
    enabled:!!extra.enabled,
    percent:extra.percent,
    from:extra.from,
    to:extra.until||extra.to,
    applicationRule:extra.timeRestriction?'departureWithin':'',
    includeReturnSector:false,
    scope:extra.scope,
    countries:extra.countries,
    airports:extra.airports,
    tzRef:'utcOffset',
    utcOffset:0
  });
}

function migrateStandby(raw){
  const home=dutyBox(),airport=dutyBox();
  if(raw?.standby?.home||raw?.standby?.airport){
    return {
      home:mergeBox(home,raw.standby.home),
      airport:mergeBox(airport,raw.standby.airport)
    };
  }
  const legacy=mergeBox(dutyBox(),raw?.standby);
  if(legacy.basis)return {home:{...legacy},airport:{...legacy}};
  return {home,airport};
}

export function creditHoursSettingsFrom(raw){
  const base=emptyCreditHoursSettings();
  if(!raw||typeof raw!=='object')return base;
  const ground={};
  for(const name of GROUND)ground[name]=mergeBox(base.ground[name],raw.ground?.[name]);
  const companyNight=migrateCompanyNight(raw);
  return {
    flight:mergeBox(base.flight,raw.flight),
    companyNight,
    additional:mergeBox(base.additional,raw.additional),
    simulator:{
      pilot:mergeBox(base.simulator.pilot,raw.simulator?.pilot),
      instructor:mergeBox(base.simulator.instructor,raw.simulator?.instructor),
      examiner:mergeBox(base.simulator.examiner,raw.simulator?.examiner)
    },
    positioning:mergeBox(base.positioning,raw.positioning),
    standby:migrateStandby(raw),
    ground
  };
}

function clockMinute(value){
  const match=String(value??'').trim().match(/^(\d{1,2}):(\d{2})$/);
  if(!match)return null;
  const hour=Number(match[1]),minute=Number(match[2]);
  if(!Number.isInteger(hour)||!Number.isInteger(minute)||hour>23||minute>59)return null;
  return hour*60+minute;
}

function departureWindowMinutes(from,until){
  const start=clockMinute(from),end=clockMinute(until);
  if(start==null||end==null)return null;
  if(start===end)return 0;
  if(end>start)return end-start;
  return (1440-start)+end;
}

export function creditWindowRejection(settings){
  const night=creditHoursSettingsFrom(settings).companyNight;
  if(!night.enabled)return '';
  const rule=String(night.applicationRule||'');
  if(!rule&&!night.from&&!night.to)return '';
  if(!night.from&&!night.to)return '';
  const span=departureWindowMinutes(night.from,night.to);
  if(span==null||span<240)return 'Departure time window must be at least 4 hours.';
  return '';
}

function wholeMinutes(value){
  if(!Number.isFinite(value))return null;
  return Math.round(value);
}

function fixedMinutes(value){
  if(value==null||String(value).trim()==='')return null;
  if(typeof value==='number'&&Number.isFinite(value)&&value>=0)return Math.round(value);
  const match=String(value).trim().match(/^(\d{1,2}):([0-5]\d)$/);
  return match?Number(match[1])*60+Number(match[2]):null;
}

function applyRounding(base,box){
  if(!box?.rounding)return base;
  const step=Number(box.minutes);
  if(!Number.isInteger(step)||step<=0)return null;
  if(box.direction!=='up'&&box.direction!=='down')return null;
  if(base%step===0)return base;
  return box.direction==='up'?Math.ceil(base/step)*step:Math.floor(base/step)*step;
}

function listCodes(value){
  return String(value||'').split(/[,;\s]+/).map(item=>item.trim().toUpperCase()).filter(Boolean);
}

function normalizeFlightBasis(basis){
  const id=String(basis||'');
  if(id==='scheduledTime'||id==='scheduledBlock')return'scheduledBlock';
  if(id==='blockTime'||id==='actualBlock')return'actualBlock';
  if(id==='airTime')return'airTime';
  if(id==='creditHours'||id==='credit')return'creditHours';
  return id;
}

export function standbyKindFromEntry(entry){
  const explicit=String(entry?.standbyType||'').toLowerCase();
  if(explicit==='home'||explicit==='airport')return explicit;
  return '';
}

export function trainingRole(row){
  if(row.dutyType==='Simulator'){
    if(row.simInstructor&&row.simExaminer)return 'Conflict';
    return row.simExaminer||row.simulatorRole==='examiner'?'Examiner':row.simInstructor||row.simulatorRole==='instructor'?'Instructor':'Trainee';
  }
  if(row.dutyType==='Flight'){
    if(row.instruction&&row.examiner)return 'Conflict';
    return row.examiner?'Examiner':row.instruction?'Instructor':Number(row.dualReceived)>0?'Trainee':'';
  }
  const role=String(row.trainerType||row.aerolineTrainerType||'').toUpperCase();
  return role==='GI'?'Instructor':role==='TNE'?'Trainee':'';
}

export function trainingRule(row,pay,subtype){
  const role=trainingRole(row);
  if(!role||role==='Conflict')return null;
  const id=row.dutyType==='Flight'?'flightTraining':row.dutyType==='Simulator'?'simulatorTraining':
    row.dutyType==='Ground Duty'&&subtype==='Ground Training'?'groundCourse':'';
  if(!id)return null;
  const box=role==='Trainee'?pay?.traineeVariable:pay?.profile?.functions?.training?pay.trainingVariable:null;
  return box?.[role==='Examiner'?id+'Examiner':id]?.creditRule;
}

// The contractual clock is independent of the astronomical logbook clock.
export function nightSettings(raw={},legacy={}){
  const box=raw||{};
  const modern=Object.hasOwn(box,'paidBy');
  const windows=box.windows||[];
  const old=windows.length?windows[0]:legacy;
  const credit=box.creditHours||{},cash=box.amount||{};
  const coeff=credit.coefficient!==''&&credit.coefficient!=null?credit.coefficient:credit.rate;
  const ambiguous=windows.length>1||box.percentage?.enabled||
    (cash.enabled&&(cash.basis!=='fixedAmount'||credit.enabled||Number(old.percent)>0));
  const enabled=modern||windows.length?!!box.enabled:!!(box.enabled||legacy.enabled||cash.enabled||credit.enabled||box.percentage?.enabled);
  return {
    enabled,definition:box.definition==='astronomical'?'astronomical':'window',
    paidBy:modern?box.paidBy:ambiguous?'':cash.enabled?'amount':'hours',
    amount:modern?box.amount??'':cash.basis==='fixedAmount'?cash.rate??'':'',
    percent:modern?box.percent??'':ambiguous?'':credit.enabled&&coeff!=null&&coeff!==''?Number(coeff)*100:old.percent??'',
    from:modern?box.from||'':windows.length>1?'':old.from||'',
    to:modern?box.to||'':windows.length>1?'':old.to||'',
    tzRef:box.tzRef||legacy.tzRef||'utcOffset',utcOffset:box.utcOffset??legacy.utcOffset??0,
    scope:box.scope||legacy.scope||'all',airports:box.airports??legacy.airports??'',countries:box.countries??legacy.countries??'',
    applicationRule:box.applicationRule||legacy.applicationRule||'timeWithin',
    includeReturnSector:!!(box.includeReturnSector??legacy.includeReturnSector)
  };
}

export function rejectNightWindows(night){
  if(!night?.enabled)return '';
  if(!['hours','amount'].includes(night.paidBy))return 'Select Amount or Hours for Night Duty.';
  const value=night.paidBy==='hours'?night.percent:night.amount;
  if(value==null||value===''||!Number.isFinite(Number(value))||Number(value)<0)
    return night.paidBy==='hours'?'Enter the Night Duty percentage.':'Enter the Night Duty amount.';
  if(['countries','airports'].includes(night.scope)&&!listCodes(night[night.scope]).length)
    return night.scope==='countries'?'Select a country.':'Select an airport.';
  if(night.definition==='astronomical')return '';
  if(night.tzRef==='utcOffset'&&(!Number.isFinite(Number(night.utcOffset))||Number(night.utcOffset)<-12||Number(night.utcOffset)>14))return 'Check the Night Duty UTC offset.';
  if(!(departureWindowMinutes(night.from,night.to)>=240))return 'Night Duty must cover at least 4 hours.';
  return '';
}

const zoneFormatters=new Map();
function nightClock(row,night,deps){
  if(!['departure','arrival'].includes(night.tzRef)){
    const offset=Math.round((Number(night.utcOffset)||0)*60);
    return m=>((m+offset)%1440+1440)%1440;
  }
  const zone=deps.zone?.(night.tzRef==='arrival'?row.arr:row.dep);
  const midnight=Date.parse(row.date+'T00:00:00Z');
  if(!zone||!Number.isFinite(midnight))return null;
  try{
    if(!zoneFormatters.has(zone))zoneFormatters.set(zone,new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}));
    const fmt=zoneFormatters.get(zone);
    const offsets=new Map();
    return m=>{
      const hour=Math.floor(m/60)*60;
      if(!offsets.has(hour))offsets.set(hour,clockMinute(fmt.format(midnight+hour*60000)));
      return (offsets.get(hour)+m-hour)%1440;
    };
  }catch{return null}
}
function selectedNightLocation(code,night,deps){
  if(!night.scope||night.scope==='all')return true;
  const codes=listCodes(night[night.scope]);
  const port=deps.airportLookup?.(code);
  const aliases=night.scope==='countries'?[port?.country||deps.airportCountry?.(code)]:[code,port?.iata,port?.icao];
  return aliases.some(value=>value&&codes.includes(String(value).toUpperCase()));
}
function nightScope(row,night,deps){
  return selectedNightLocation(row.dep,night,deps);
}

function flightInterval(row,deps){
  const source=row.payContributions?.find(item=>item.method==='time')?.source||
    timeFields[normalizeFlightBasis(deps.flightBasis)];
  const pair=sourceClocks[source];
  if(pair&&source!=='totalDuty'&&row[pair[0]]&&(row[pair[1]]||deps.pay.nightPay.applicationRule==='departureWithin'))return pair;
  return row.out&&row.in?sourceClocks.block:sourceClocks.schedBlock;
}

function flightStart(row){
  const clock=row?.out||row?.schedOut||row?.onDuty||'';
  const value=row?.date&&clock?Date.parse(`${row.date}T${clock}:00Z`):NaN;
  return Number.isFinite(value)?value:null;
}
function sameNightDuty(flight,row){
  if(row.dutyRootId&&(flight.id===row.dutyRootId||flight.dutyRootId===row.dutyRootId))return true;
  if(flight.dutyRootId&&row.id===flight.dutyRootId)return true;
  if(row.dutyControl?.memberIds?.includes(flight.id)||flight.dutyControl?.memberIds?.includes(row.id))return true;
  return !!(row.aerolineBlockId&&flight.aerolineBlockId&&String(row.aerolineBlockId)===String(flight.aerolineBlockId));
}
function linkedNightReturnOrigin(row,night,deps,flights){
  const start=flightStart(row);
  if(start==null||!row?.dep)return null;
  const earlier=(flights||[]).filter(item=>item&&item.id!==row.id&&(!item.dutyType||item.dutyType==='Flight')&&
    flightStart(item)!=null&&flightStart(item)<start&&sameNightDuty(item,row))
    .sort((a,b)=>flightStart(a)-flightStart(b)||String(a.id).localeCompare(String(b.id)));
  for(let index=earlier.length-1;index>=0;index--){
    const origin=earlier[index];
    if(!selectedNightLocation(origin.dep,night,deps))continue;
    if(earlier.slice(index).some(item=>selectedNightLocation(item.arr,night,deps)))continue;
    return origin;
  }
  return null;
}
function linkedReturnShare(row,night,deps){
  if(!night?.includeReturnSector||!['airports','countries'].includes(night.scope)||row?.dutyType&&row.dutyType!=='Flight')return null;
  const origin=linkedNightReturnOrigin(row,night,deps,deps.flights?.()||[]);
  return origin?nightShare(origin,night,deps):null;
}
function nightShare(row,night,deps){
  if(!nightScope(row,night,deps))return 0;
  const rule=night.applicationRule;
  if(night.definition==='astronomical'){
    if(rule!=='timeWithin')return deps.nightEndpoint?.(row,rule==='arrivalWithin')?1:0;
    const minutes=readNumber(row.night);
    const block=readNumber(row.block);
    return block>0&&minutes>0?Math.min(1,minutes/block):0;
  }
  const [a,b]=flightInterval(row,deps);
  const start=clockMinute(row[a]),end=clockMinute(row[b]);
  const from=clockMinute(night.from),to=clockMinute(night.to);
  if(from==null||to==null)return 0;
  const local=nightClock(row,night,deps);
  if(!local)return 0;
  const inside=m=>{const t=local(m);return from<to?t>=from&&t<to:t>=from||t<to};
  if(rule==='departureWithin')return start!=null&&inside(start)?1:0;
  if(start==null||end==null||start===end)return 0;
  const span=(end-start+1440)%1440;
  if(rule==='arrivalWithin')return inside(start+span)?1:0;
  let minutes=0;
  for(let i=0;i<span;i++)if(inside(start+i))minutes++;
  return minutes/span;
}

// Rebuild from the recorded duration, never from the last uplifted result.
function timeResult(item,value){
  let minutes=item.percent===null?null:value;
  if(minutes!=null&&item.percent!=null)minutes=minutes*item.percent/100;
  if(minutes!=null&&item.rounding)minutes=applyRounding(minutes,item.rounding);
  return minutes==null?null:wholeMinutes(minutes);
}

function updateMinutes(item,value){
  delete item.minutes;
  delete item.premium;
  if(item.source==='fixed'||item.rounding||item.percent!==undefined)item.minutes=timeResult(item,value);
  return item;
}

// The final time belongs to the primary method. Only cash remains separate.
function flightCredit(row,item,base,deps){
  const rule=deps.pay.nightPay;
  const result={minutes:base,night:null};
  if(!rule?.enabled||rejectNightWindows(rule))return result;
  const linked=linkedReturnShare(row,rule,deps);
  const share=linked==null?nightShare(row,rule,deps):linked;
  if(!share)return result;
  if(rule.paidBy==='amount')result.night={amount:Number(rule.amount)};
  else if(base>0&&!item?.premium?.enabled)
    result.minutes=base+wholeMinutes(base*share*Number(rule.percent)/100);
  return result;
}

function assignFlightNight(row,previous,deps,changed){
  if(row.dutyType!=='Flight'){
    delete row.nightDutyCredit;
    return row;
  }
  if(row.manualFields?.credit||row.fieldSources?.credit==='manual')return row;
  if(!changed){
    row.nightDutyCredit=previous?.nightDutyCredit;
    return row;
  }
  const item=row.payContributions.find(c=>c.method==='time');
  const base=item?contributionValue(row,item):null;
  const result=flightCredit(row,item,base,deps);
  if(item&&result.minutes!==base){
    item.minutes=result.minutes;

  }
  row.nightDutyCredit=result.night;
  return row;
}

export function nightDutyFacts(flights){
  const fixed=flights.find(row=>row.nightDutyCredit?.amount>0);
  return {nightAmount:fixed?.nightDutyCredit.amount||0};
}

// A time basis can be the main flight credit or an additional contract rate.
export const flightTimeMethods=Object.freeze({
  scheduled:{basis:'scheduledBlock',label:'Scheduled Time'},
  block:{basis:'actualBlock',label:'Actual Block'},
  air:{basis:'airTime',label:'Air Time'}
});
const tierIds={scheduled:'variable.scheduled',block:'variable.block',posTime:'variable.posTime',posFixed:'variable.posFixed',posDistance:'variable.posDistance',time:'paymentTiers',duty:'variable.duty',air:'variable.air',distance:'variable.distance',sector:'variable.sector'};
const methodNames={posTime:'Positioning',time:'Flight',duty:'Duty',distance:'Distance',sector:'Sector',...Object.fromEntries(Object.entries(flightTimeMethods).map(([id,m])=>[id,m.label]))};
const timeFields={scheduledBlock:'schedBlock',actualBlock:'block',airTime:'airTime',duration:'totalDuty',totalDuty:'totalDuty',percentage:'totalDuty',scheduled:'schedBlock',actual:'simulatorTime',fixed:'fixed'};
const sourceClocks={schedBlock:['schedOut','schedIn'],block:['out','in'],airTime:['off','on'],totalDuty:['onDuty','offDuty']};
function readNumber(value){
  if(value==null||value==='')return null;
  return Number.isFinite(Number(value))?Number(value):fixedMinutes(value);
}
export function contributionValue(row,item){
  if(!item)return null;
  if(item.source==='sector')return 1;
  if(Object.prototype.hasOwnProperty.call(item,'minutes'))return readNumber(item.minutes);
  return readNumber(row[item.source]);
}
export function creditIsManual(row){
  return !!(row?.manualFields?.credit||row?.fieldSources?.credit==='manual');
}
export function readableStoredCredit(row){
  if(!row)return null;
  if(creditIsManual(row)||row.payContributions||row.nightDutyCredit?.minutes){
    const minutes=primaryMinutes(row);
    if(minutes!=null)return minutes;
  }
  if(Object.prototype.hasOwnProperty.call(row,'credit'))return readNumber(row.credit);
  return null;
}
export function primaryMinutes(row){
  if(creditIsManual(row)){
    const manual=readNumber(row?.credit);
    const saved=readNumber(row?.nightDutyCredit?.minutes);
    return manual!=null&&saved>0?manual+saved:manual;
  }
  const time=row?.payContributions?.find(x=>x.method==='time'||x.method==='posTime');
  const contributed=time?contributionValue(row,time):null;
  const base=contributed!=null?contributed:readNumber(row?.credit);
  // 0059 stored two quantities. Read them without applying current settings or rewriting the record.
  const saved=readNumber(row?.nightDutyCredit?.minutes);
  return base!=null&&saved>0?base+saved:base;
}
export function briefingCredits(groups){
  const unique=new Map();
  for(const group of groups){
    const entries=group.kind==='flight'?(group.items||[]):group.entryId?[group]:[];
    for(const entry of entries){
      const id=entry?.id||entry?.entryId;
      if(id)unique.set(id,entry);
    }
  }
  let creditMinutes=0,creditAvailable=false;
  for(const entry of unique.values()){
    const minutes=primaryMinutes(entry);
    if(minutes==null)continue;
    creditAvailable=true;
    creditMinutes+=minutes;
  }
  return {creditMinutes,creditAvailable};
}
export function creditLabels(row){
  const labels=(row.payContributions||[]).filter(c=>tierIds[c.method]===c.tierId&&(c.minutes!=null||(c.method==='time'&&row.nightDutyCredit?.minutes>0))).map(c=>({
    label:c.method==='time'&&row.dutyType==='Flight'?'Credit Hours':'Credit · '+(c.method==='time'?row.dutyType:methodNames[c.method]),minutes:c.method==='time'?primaryMinutes(row):c.minutes
  }));

  return labels;
}
function primaryRule(row,settings,deps){
  const training=trainingRule(row,deps.pay,deps.groundSubtype?.(row));
  if(training?.basis)return training;
  switch(row.dutyType){
    case 'Flight':return deps.pay.variable.time?.flightRule||settings.flight;
    case 'Positioning':return settings.positioning;
    case 'Simulator':return training||settings.simulator[trainingRole(row)==='Examiner'?'examiner':trainingRole(row)==='Instructor'?'instructor':'pilot'];
    case 'Standby':return settings.standby[standbyKindFromEntry(row)];
    case 'Ground Duty':return training||settings.ground[deps.groundSubtype?.(row)];
  }
}
function timeContribution(method,rule){
  const basis=normalizeFlightBasis(rule?.basis);
  const source=timeFields[basis];
  if(!source)return null;
  const item={method,tierId:tierIds[method],source,unit:'min'};
  if(basis==='fixed')item.minutes=fixedMinutes(rule.fixed);
  if(basis==='percentage'||rule.usePercent)item.percent=rule.percent===''||rule.percent==null?null:Number(rule.percent);
  if(rule.rounding&&basis!=='fixed')item.rounding={rounding:true,minutes:Number(rule.minutes),direction:rule.direction};
  return item;
}
function positioningMethods(pay){
  const {posTime:time,posDistance:distance,posFixed:fixed}=pay.variable;
  const items=[];
  if(fixed.enabled)items.push({method:'posFixed',tierId:tierIds.posFixed,source:'sector',unit:'sector'});
  if(time.enabled){
    const item=timeContribution(time.target==='flight'?'time':'posTime',time);
    if(item)items.push(item);
  }
  if(distance.enabled){
    const flight=distance.target==='flight',method=flight?'distance':'posDistance';
    items.push({method,tierId:tierIds[method],source:'distanceNm',unit:'NM',
      basis:flight?pay.variable.distance.basis:distance.basis});
  }
  return items;
}

export function positioningFields(entry,pay){
  const items=entry?.dutyType==='Positioning'&&Array.isArray(entry.payContributions)
    ?entry.payContributions:positioningMethods(pay);
  const distance=items.find(item=>item.source==='distanceNm');
  return {block:items.some(item=>item.source==='block'),airTime:items.some(item=>item.source==='airTime'),
    distance,unit:distance?.method==='posDistance'?pay.variable.posDistance.unit:pay.distanceUnit};
}

function methodsFor(row,settings,deps){
  const pay=deps.pay,variable=pay.variable,flight=row.dutyType==='Flight';
  const items=[];
  if(variable.duty?.enabled)items.push(timeContribution('duty',{...variable.duty,basis:'duration'}));
  if(row.dutyType==='Positioning'&&variable.posTime)return [...positioningMethods(pay),...items];
  const primary=primaryRule(row,settings,deps);
  if(pay.paymentTiers.enabled||variable.time.enabled){
    const t=timeContribution('time',primary);
    if(t)items.push(t);
  }
  if(flight){
    const main=items.find(item=>item.method==='time');
    for(const [id,{basis}] of Object.entries(flightTimeMethods)){
      if(variable[id]?.enabled&&main?.source!==timeFields[basis])
        items.push(timeContribution(id,{...variable[id],basis}));
    }
    if(variable.distance.enabled)items.push({method:'distance',tierId:tierIds.distance,source:'distanceNm',unit:'NM',basis:variable.distance.basis});
    if(variable.sector.enabled)items.push({method:'sector',tierId:tierIds.sector,source:'sector',unit:'sector'});
  }
  return items;
}

const nightKeys=['date','dep','arr','schedOut','schedIn','out','in'];
function operationalChange(row,previous,source){
  const clocks=source==='totalDuty'?['onDuty','offDuty']:sourceClocks[source]||[];
  if(clocks.some(k=>(row[k]||'')!==(previous[k]||'')))return true;
  if(row.dutyType==='Flight'&&[...nightKeys,'off','on','night'].some(k=>(row[k]||'')!==(previous[k]||'')))return true;
  if(source==='simulatorTime'&&(row.schedOut!==previous.schedOut||row.schedIn!==previous.schedIn))return true;
  return readNumber(row[source])!==readNumber(previous[source])&&
    (readNumber(previous[source])!=null||readNumber(row[source])>0);
}

export function needsDistanceSource(row){
  return readNumber(row?.distanceNm)!=null&&!row?.manualFields?.distanceNm&&
    !row?.fieldSources?.distanceNm;
}

// An unclassified number stays unclassified until the user chooses its origin.
function bindDistance(row,previous,item,deps){
  const prior=readNumber(previous?.distanceNm);
  const supplied=readNumber(row.distanceNm);
  const src=row.fieldSources?.distanceNm||previous?.fieldSources?.distanceNm;
  const manual=row.manualFields?.distanceNm||src==='manual';
  const moved=previous&&(previous.dep!==row.dep||previous.arr!==row.arr);
  const selected=src==='calculated'&&previous?.fieldSources?.distanceNm!=='calculated';
  if(!manual&&((src==='calculated'&&(selected||moved||prior==null))||(!src&&supplied==null&&prior==null))){
    const computed=row.dep&&row.arr?deps.resolveNm(row,item.basis):null;
    if(computed==null&&selected&&needsDistanceSource(previous)&&!moved){
      row.distanceNm=prior;
      row.fieldSources={...row.fieldSources};
      delete row.fieldSources.distanceNm;
      return;
    }
    row.distanceNm=computed;
    row.fieldSources={...row.fieldSources,distanceNm:'calculated'};
  }else{
    row.distanceNm=supplied??prior;
    if(src||manual)row.fieldSources={...row.fieldSources,distanceNm:manual?'manual':src};
  }
}

// Explicit Copy selects the same stored method and Night calculation as an automatic assignment.
export function copyEntryCredit(row,settings,deps){
  if(row.locked)return null;
  const automatic={...row,credit:null,
    manualFields:{...row.manualFields,credit:false},timeOverrides:{...row.timeOverrides,credit:false},
    fieldSources:{...row.fieldSources,credit:'calculated'}};
  let items=methodsFor(automatic,settings,deps).filter(Boolean);
  const method=row.dutyType==='Positioning'?'posTime':'time';
  let primary=items.find(item=>item.method==='time'||item.method==='posTime');
  if(!primary){
    primary=timeContribution(method,primaryRule(automatic,settings,deps));
    if(primary)items=[primary,...items];
  }
  let assigned=bindContributions(automatic,null,settings,deps,items);
  let minutes=readableStoredCredit(assigned);
  if(minutes==null){
    const fallback=copyCreditMinutes(row);
    if(fallback==null)return null;
    const sources={Flight:['block','schedBlock'],Positioning:['schedBlock','block'],Simulator:['simulatorTime','schedBlock','totalDuty'],Standby:['totalDuty'],'Ground Duty':['totalDuty','block']};
    const source=(sources[row.dutyType]||['totalDuty','schedBlock']).find(key=>readNumber(row[key])===fallback);
    if(source){
      const item={...(primary||{method,tierId:tierIds[method],unit:'min'}),source};
      items=[item,...items.filter(entry=>entry!==primary)];
      assigned=bindContributions(automatic,null,settings,deps,items);
      minutes=readableStoredCredit(assigned);
    }
    if(minutes==null)minutes=fallback;
  }
  return {minutes,night:assigned.nightDutyCredit??null,contributions:assigned.payContributions||[]};
}

// Copy a recorded duration once, independently of payment settings.
export function copyCreditMinutes(row){
  if(row.locked||ABSENCE.has(row.dutyType))return null;
  if(row.dutyType==='Flight'&&readNumber(row.block)===0)return 0;
  if(row.dutyType==='Standby'&&readNumber(row.totalDuty)===0)return 0;
  const sources={
    Flight:['block','schedBlock'],
    Positioning:['schedBlock','block'],
    Simulator:['simulatorTime','schedBlock','totalDuty'],
    Standby:['totalDuty'],
    'Ground Duty':['totalDuty','block']
  };
  for(const key of sources[row.dutyType]||['totalDuty','schedBlock']){
    const minutes=readNumber(row[key]);
    if(minutes>0)return minutes;
  }
  return null;
}

export function manualCreditContributions(row,items){
  const separate=row.dutyType==='Positioning'&&items.some(x=>x.method==='posTime');
  const others=items.filter(x=>x.method!=='time'&&x.method!=='posTime');
  if(separate)others.push({method:'posTime',tierId:tierIds.posTime,source:'credit',unit:'min'});
  return others;
}

// No tier rates or monthly totals are stored on an Entry.
export function bindContributions(input,previous,settings,deps,selected=null){
  if(previous?.locked||input.locked||ABSENCE.has(input.dutyType))return input;
  const row={...input};
  const same=previous&&previous.dutyType===row.dutyType;
  const saved=same&&Array.isArray(previous.payContributions)?previous.payContributions:null;
  const imported=row.creditImported||row.source==='logten'||row.fieldSources?.credit==='logten';
  const dutyChanged=!!same&&readNumber(row.totalDuty)!==readNumber(previous.totalDuty);
  const routeChanged=!!same&&(previous.dep!==row.dep||previous.arr!==row.arr);
  const assignedSource=!!same&&previous.fieldSources?.distanceNm!==row.fieldSources?.distanceNm;
  const distanceSource=row.fieldSources?.distanceNm||previous?.fieldSources?.distanceNm;
  const refreshDistance=!deps.preview&&['Flight','Positioning'].includes(row.dutyType)&&
    distanceSource==='calculated'&&(assignedSource||routeChanged);
  const refreshUnpaidDistance=()=>{
    const basis=row.dutyType==='Positioning'?deps.pay.variable.posDistance?.basis:deps.pay.variable.distance?.basis;
    bindDistance(row,previous,{basis},deps);
  };
  if(imported){
    // The imported flight credit is independent of the duty and route on this row.
    if(refreshDistance)refreshUnpaidDistance();
    if(saved){
      const existing=row.manualFields?.credit?manualCreditContributions(row,saved):saved;
      row.payContributions=dutyChanged?existing.map(item=>{
        if(item.method!=='duty')return item;
        return updateMinutes({...item},readNumber(row.totalDuty));
      }):existing;
    }
    return row;
  }
  const roleChanged=same&&(trainingRole(previous)!==trainingRole(row)||
    (row.dutyType==='Ground Duty'&&deps.groundSubtype?.(previous)!==deps.groundSubtype?.(row))||
    (row.dutyType==='Standby'&&standbyKindFromEntry(previous)!==standbyKindFromEntry(row)));
  const manual=selected===null&&(creditIsManual(row)||creditIsManual(previous));
  if(manual){
    if(previous&&readNumber(previous.credit)!=null&&readNumber(row.credit)==null)row.credit=previous.credit;
    row.manualFields={...(row.manualFields||{}),credit:true};
    row.fieldSources={...(row.fieldSources||{}),credit:'manual'};
  }
  const missingReadable=!manual&&same&&readableStoredCredit(previous)==null;
  const legacy=same&&!saved&&previous.activityStatus!=='DRAFT'&&!missingReadable;
  // An existing Entry with no readable credit is assigned the same way as a new Entry,
  // so preview credit can be stored. Saved readable methods stay on their original rules.
  let items=selected||(missingReadable?methodsFor(row,settings,deps):saved||(legacy?[]:methodsFor(row,settings,deps)));
  if(!selected&&same&&(legacy||saved)&&!missingReadable){
    const current=methodsFor(row,settings,deps);
    const wants=item=>{
      if(item.method==='duty')return dutyChanged;
      if(item.source==='distanceNm')return routeChanged||assignedSource;
      if(item.method==='time'||item.method==='posTime')return roleChanged||operationalChange(row,previous,item.source);
      return false;
    };
    if(roleChanged)items=items.filter(item=>item.method!=='time');
    for(const item of current){
      if(wants(item)&&!items.some(x=>x.method===item.method))items=[...items,item];
    }
    if(legacy&&!items.length&&!roleChanged){
      if(refreshDistance)refreshUnpaidDistance();
      if(!manual&&Object.hasOwn(previous,'credit'))row.credit=previous.credit;
      return row;
    }
  }
  if(refreshDistance&&!items.some(item=>item.source==='distanceNm'))refreshUnpaidDistance();
  if(manual)items=manualCreditContributions(row,items);
  const keepCredit=(legacy||saved?.length===0)&&!roleChanged&&!manual&&!missingReadable&&!items.some(item=>item.method==='time'||item.method==='posTime')&&previous.credit!=null;
  if(keepCredit)row.credit=previous.credit;

  const result=[];
  let refreshNight=!same||!!selected||!!roleChanged||missingReadable;
  if(same&&row.dutyType==='Flight'){
    refreshNight=refreshNight||[...nightKeys,'off','on'].some(k=>(row[k]||'')!==(previous[k]||''))||
      (readNumber(row.night)||0)!==(readNumber(previous.night)||0)||
      String(row.dutyRootId||'')!==String(previous.dutyRootId||'');
  }
  for(const original of items){
    if(!tierIds[original.method]||tierIds[original.method]!==original.tierId)continue;
    const item={...original},field=item.source;
    if(item.source==='distanceNm'){
      if(!deps.preview)bindDistance(row,previous,item,deps);
    }else if(item.unit==='min'){
      const pair=sourceClocks[field];
      if(pair&&field!=='totalDuty'&&field!=='block'&&field!=='airTime'&&row[pair[0]]&&row[pair[1]]&&
        (row[field]==null||row[field]===''||previous&&pair.some(k=>row[k]!==previous[k])&&row[field]===previous[field])&&
        !row.manualFields?.[field]&&!row.timeOverrides?.[field]){
        row[field]=deps.timeSpanMins(row[pair[0]],row[pair[1]]);
      }
      if(item.method!=='duty'&&field==='totalDuty'&&row.totalDuty==null&&!row.dutyRootId&&row.onDuty&&row.offDuty&&!row.manualDutyMode){
        row.totalDuty=deps.timeSpanMins(row.onDuty,row.offDuty);
      }
      const value=field==='fixed'?item.minutes:readNumber(row[field]);
      const changed=!saved||!saved.includes(original)||readNumber(row[field])!==readNumber(previous[field])||
        (item.method==='time'&&row.dutyType==='Flight'&&refreshNight)||
        (item.premium&&nightKeys.some(k=>row[k]!==previous[k]));
      if(changed){
        if(item.method==='time')refreshNight=true;
        updateMinutes(item,value);
      }
    }
    result.push(item);
  }
  row.payContributions=result;
  const assigned=assignFlightNight(row,previous,deps,refreshNight);
  if(manual){
    assigned.credit=readNumber(assigned.credit)??readNumber(previous?.credit)??readNumber(row.credit);
    assigned.manualFields={...(assigned.manualFields||{}),credit:true};
    assigned.fieldSources={...(assigned.fieldSources||{}),credit:'manual'};
    return assigned;
  }
  if(keepCredit)return assigned;
  const minutes=primaryMinutes(assigned);
  if(minutes!=null){
    assigned.credit=minutes;
    assigned.fieldSources={...(assigned.fieldSources||{}),credit:'calculated'};
  }else{
    delete assigned.credit;
    if(assigned.coreInput?.creditDisplay)assigned.coreInput={...assigned.coreInput,creditDisplay:''};
    assigned.fieldSources={...(assigned.fieldSources||{}),credit:'calculated'};
  }
  return assigned;
}

// Only the closing entry supplies payable duty. Do not infer it from clocks or sessions.
function closingDuty(row,enabled){
  const control=row.dutyControl;
  if(control&&(control.state!=='CLOSED'||(control.endEntryId||control.memberIds?.at(-1))!==row.id))return null;
  if(ABSENCE.has(row.dutyType)||!(readNumber(row.totalDuty)>0))return null;
  const saved=row.payContributions?.find(c=>c.method==='duty'&&c.tierId===tierIds.duty);
  if(!saved&&!enabled)return null;
  const value=saved?contributionValue(row,saved):readNumber(row.totalDuty);
  if(value==null)return null;
  return {id:row.id,method:'duty',tierId:tierIds.duty,value,unit:'min'};
}
export function monthlyContributions(rows,dutyEnabled=false){
  const missingDistances=new Map();
  const totals={posTime:0,posFixed:0,posDistance:0,posDistanceMissing:false,duty:0,air:0,scheduled:0,block:0,distance:0,sector:0,distanceMissing:false,methods:[],items:[]};
  const seen=new Set(),duties=new Set(),methods=new Set();
  for(const row of rows){
    const duty=closingDuty(row,dutyEnabled);
    const dutyId=row.dutyControl?.id||row.dutyRootId||row.id;
    if(duty&&!duties.has(dutyId)){
      duties.add(dutyId);
      methods.add('duty');
      totals.duty+=duty.value;
      totals.items.push(duty);
    }
    for(const item of row.payContributions||[]){
      const {method,tierId}=item;
      if(method==='duty'||!tierIds[method]||tierIds[method]!==tierId||seen.has(row.id+'|'+method))continue;
      const value=method==='time'?primaryMinutes(row):contributionValue(row,item);
      methods.add(method);
      if(value==null){
        if(method==='distance')totals.distanceMissing=true;
        if(method==='posDistance')totals.posDistanceMissing=true;
        if(method==='distance'||method==='posDistance'){
          const {id,date,dutyType,flightNo,dep,arr}=row;
          missingDistances.set(id,{id,date,dutyType,flightNo,dep,arr});
        }
        continue;
      }
      seen.add(row.id+'|'+method);
      totals.items.push({id:row.id,method,tierId,value,unit:item.unit});
      // Primary time already flows through the roster credit reader.
      if(method!=='time')totals[method]+=value;
    }
  }
  totals.methods=[...methods];
  totals.missingDistances=[...missingDistances.values()];
  return totals;
}
