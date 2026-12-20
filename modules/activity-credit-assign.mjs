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
    flight:{basis:'',rounding:false,direction:'',minutes:''},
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

function clockSpan(start,end,timeSpanMins){
  if(!start||!end)return null;
  const span=timeSpanMins(start,end);
  return Number.isFinite(span)?span:null;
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

// Only previously configured entry premiums can alter the stored credit.
function companyNightApplies(entry,night,deps){
  if(!night.enabled||!Number.isFinite(Number(night.percent)))return false;
  if(!night.from&&!night.to)return nightScope(entry,night,deps);
  const actual=!(entry.schedOut&&entry.schedIn);
  return nightParts(entry,{...night,windows:[night]},deps,actual)[0]>0;
}

function timeBasis(entry,basis,timeSpanMins){
  const id=normalizeFlightBasis(basis);
  if(id==='scheduledBlock')return clockSpan(entry?.schedOut,entry?.schedIn,timeSpanMins);
  if(id==='actualBlock'){
    const flown=clockSpan(entry?.out,entry?.in,timeSpanMins);
    if(flown!=null)return flown;
    if(entry&&Object.prototype.hasOwnProperty.call(entry,'block')&&entry.block!=null&&entry.block!==''){
      const stored=Number(entry.block);
      return Number.isFinite(stored)&&stored>=0?stored:null;
    }
    return null;
  }
  if(id==='airTime')return clockSpan(entry?.off,entry?.on,timeSpanMins);
  return null;
}

function dutyBasis(entry,box,timeSpanMins){
  const basis=String(box?.basis||'');
  if(!basis)return {action:'keep'};
  if(basis==='fixed'){
    const fixed=fixedMinutes(box.fixed);
    return fixed==null?{action:'set',minutes:null}:{action:'set',minutes:fixed};
  }
  const duration=entry.totalDuty!=null&&entry.totalDuty!==''&&Number.isFinite(Number(entry.totalDuty))?Number(entry.totalDuty):clockSpan(entry.onDuty,entry.offDuty,timeSpanMins);
  if(duration==null)return {action:'set',minutes:null};
  if(basis==='duration')return {action:'set',minutes:wholeMinutes(duration)};
  if(basis==='percentage'){
    const percent=Number(box.percent);
    if(!Number.isFinite(percent))return {action:'set',minutes:null};
    return {action:'set',minutes:wholeMinutes(duration*percent/100)};
  }
  return {action:'keep'};
}

function simulatorRole(entry,box,timeSpanMins){
  const basis=String(box?.basis||'');
  if(!basis)return null;
  if(basis==='fixed')return fixedMinutes(box.fixed);
  if(basis==='scheduled')return clockSpan(entry?.schedOut,entry?.schedIn,timeSpanMins);
  if(basis==='actual'){
    if(!entry||!Object.prototype.hasOwnProperty.call(entry,'simulatorTime')||entry.simulatorTime==null||entry.simulatorTime==='')return null;
    const stored=typeof entry.simulatorTime==='number'?entry.simulatorTime:clockMinute(entry.simulatorTime);
    return stored==null?null:stored;
  }
  return null;
}

function setMinutes(minutes){
  return {action:'set',minutes:minutes==null?null:wholeMinutes(minutes)};
}

export function standbyKindFromEntry(entry){
  const explicit=String(entry?.standbyType||'').toLowerCase();
  if(explicit==='home'||explicit==='airport')return explicit;
  const remarks=String(entry?.remarks||'').toUpperCase();
  if(/\bHSBY\b/.test(remarks)||remarks.includes('HOME STANDBY'))return'home';
  if(/\bAIRPORT STANDBY\b/.test(remarks))return'airport';
  if(/\bSTBY\b/.test(remarks))return'airport';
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

export function creditInputsChanged(old,row,settings,deps){
  if(!old||old.dutyType!==row.dutyType)return true;
  const type=row.dutyType;
  const role=trainingRole(row);
  if(old.activityStatus==='DRAFT'&&row.activityStatus!=='DRAFT')return true;
  if(role!==trainingRole(old)||row.groundDutyType!==old.groundDutyType)return true;
  if(type==='Standby'&&standbyKindFromEntry(old)!==standbyKindFromEntry(row))return true;
  const rule=trainingRule(row,deps.pay,deps.groundSubtype?.(row));
  const basis=normalizeFlightBasis(rule?.basis||(
    type==='Flight'?settings.flight.basis:type==='Positioning'?settings.positioning.basis:
    type==='Simulator'?settings.simulator[role==='Examiner'?'examiner':role==='Instructor'?'instructor':'pilot']?.basis:
    type==='Standby'?settings.standby[standbyKindFromEntry(row)]?.basis:settings.ground[deps.groundSubtype?.(row)]?.basis));
  const keys=({scheduledBlock:['schedOut','schedIn'],actualBlock:['out','in','block'],airTime:['off','on','airTime'],
    scheduled:['schedOut','schedIn'],actual:['simulatorTime'],duration:['onDuty','offDuty','totalDuty'],
    percentage:['onDuty','offDuty','totalDuty'],totalDuty:['onDuty','offDuty','totalDuty']})[basis]||[];
  if(type==='Flight'&&settings.companyNight.enabled)keys.push('date','dep','arr','schedOut','schedIn','out','in');
  return keys.some(k=>(old[k]??'')!==(row[k]??''));
}

export function assignActivityCredit(entry,settings,deps={}){
  const cfg=creditHoursSettingsFrom(settings);
  const type=deps.canonicalDutyType?.(entry?.dutyType||'')||entry?.dutyType||'';
  const timeSpanMins=deps.timeSpanMins||(()=>null);
  if(ABSENCE.has(type)||entry.locked)return {action:'keep'};
  if(trainingRole(entry)==='Conflict')return {action:'reject',message:'Choose Instructor or Examiner.'};
  const training=trainingRule(entry,deps.pay,deps.groundSubtype?.(entry));
  if(training?.basis){
    let minutes;
    if(training.basis==='fixed')minutes=fixedMinutes(training.fixed);
    else if(type==='Simulator')minutes=simulatorRole(entry,training,timeSpanMins);
    else if(['duration','percentage'].includes(training.basis))minutes=dutyBasis(entry,training,timeSpanMins).minutes;
    else minutes=timeBasis(entry,training.basis,timeSpanMins);
    return setMinutes(minutes==null?null:applyRounding(minutes,training));
  }
  if(type==='Flight'){
    const rejection=creditWindowRejection(cfg);
    if(rejection)return {action:'reject',message:rejection};
    const basis=normalizeFlightBasis(cfg.flight.basis);
    if(!basis)return {action:'keep'};
    if(basis==='creditHours')return {action:'keep'};
    const base=timeBasis(entry,basis,timeSpanMins);
    if(base==null)return setMinutes(null);
    const rounded=applyRounding(base,cfg.flight);
    if(rounded==null)return setMinutes(null);
    const night=cfg.companyNight;
    const finalValue=companyNightApplies(entry,night,deps,timeSpanMins)?rounded*(1+Number(night.percent)/100):rounded;
    return setMinutes(finalValue);
  }
  if(type==='Positioning'){
    const basis=normalizeFlightBasis(cfg.positioning.basis)||String(cfg.positioning.basis||'');
    if(!basis)return {action:'keep'};
    if(basis==='fixed')return setMinutes(fixedMinutes(cfg.positioning.fixed));
    const base=timeBasis(entry,basis,timeSpanMins);
    if(base==null)return setMinutes(null);
    return setMinutes(applyRounding(base,cfg.positioning));
  }
  if(type==='Simulator'){
    if(training)return entry.fieldSources?.credit==='calculated'?setMinutes(null):{action:'keep'};
    const roles=cfg.simulator;
    const box=trainingRole(entry)==='Examiner'?roles.examiner:trainingRole(entry)==='Instructor'?roles.instructor:roles.pilot;
    if(!String(box.basis||''))return {action:'keep'};
    return setMinutes(simulatorRole(entry,box,timeSpanMins));
  }
  if(type==='Standby'){
    const kind=standbyKindFromEntry(entry);
    if(!kind)return {action:'keep'};
    return dutyBasis(entry,cfg.standby[kind]||dutyBox(),timeSpanMins);
  }
  if(type==='Ground Duty'){
    if(training)return entry.fieldSources?.credit==='calculated'?setMinutes(null):{action:'keep'};
    const subtype=deps.groundSubtype?.(entry)||'Ground Training';
    return dutyBasis(entry,cfg.ground[subtype]||dutyBox(),timeSpanMins);
  }
  return {action:'keep'};
}

// The contractual clock is independent of the astronomical logbook clock.
export function nightSettings(box,legacy){
  if(Array.isArray(box.windows))return box;
  const old=legacy?.enabled;
  return {...box,enabled:!!(old||box.enabled||box.amount?.enabled||box.creditHours?.enabled||box.percentage?.enabled),
    tzRef:legacy?.tzRef||'utcOffset',utcOffset:legacy?.utcOffset??0,
    scope:legacy?.scope||'all',airports:legacy?.airports||'',countries:legacy?.countries||'',
    applicationRule:legacy?.applicationRule||'timeWithin',includeReturnSector:!!legacy?.includeReturnSector,
    windows:[{from:legacy?.from||'',to:legacy?.to||'',percent:old?legacy.percent:'',entry:!!old}]};
}

export function rejectNightWindows(night){
  if(!night?.enabled)return '';
  if(night.tzRef==='utcOffset'&&(!Number.isFinite(Number(night.utcOffset))||Number(night.utcOffset)<-12||Number(night.utcOffset)>14))return 'Check the Night Duty UTC offset.';
  const seen=new Set();
  for(const w of night.windows||[]){
    if(!w.from&&!w.to&&night.windows.length===1&&w.entry)continue;
    const span=departureWindowMinutes(w.from,w.to);
    if(!span||span<240)return 'Each Night Duty window must cover at least 4 hours.';
    for(let i=0;i<span;i++){
      const minute=(clockMinute(w.from)+i)%1440;
      if(seen.has(minute))return 'Night Duty windows must not overlap.';
      seen.add(minute);
    }
  }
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
function nightScope(row,night,deps){
  const applies=code=>night.scope==='airports'?listCodes(night.airports).includes(String(code||'').toUpperCase()):
    night.scope==='countries'?listCodes(night.countries).includes(String(deps.airportCountry?.(code)||'').toUpperCase()):true;
  return applies(row.dep)||(night.includeReturnSector&&applies(row.arr));
}
function nightParts(row,night,deps,actual){
  const start=clockMinute(actual?row.out:row.schedOut),end=clockMinute(actual?row.in:row.schedIn);
  const result=night.windows.map(()=>0);
  if(start==null||end==null||!nightScope(row,night,deps))return result;
  const span=(end-start+1440)%1440;
  const local=nightClock(row,night,deps);
  if(!local||!span)return result;
  const windows=night.windows.map(w=>[clockMinute(w.from),clockMinute(w.to)]);
  function add(m,n){
    const t=local(m);
    const i=windows.findIndex(([a,b])=>a!=null&&b!=null&&(a<b?t>=a&&t<b:t>=a||t<b));
    if(i>=0)result[i]+=n;
  }
  if(night.applicationRule==='departureWithin')add(start,span);
  else if(night.applicationRule==='arrivalWithin')add(start+span,span);
  else for(let i=0;i<span;i++)add(start+i,1);
  return result;
}

export function nightDutyFacts(flights,night,deps){
  const totals={nightHours:0,scheduledNightHours:0,nightCreditHours:0,nightBonus:0};
  if(!night?.enabled||!night.windows?.length)return totals;
  for(const row of flights){
    const actual=nightParts(row,night,deps,true),scheduled=nightParts(row,night,deps,false);
    const flown=clockMinute(row.out)!=null&&clockMinute(row.in)!=null;
    const minutes=flown?actual:scheduled;
    const duration=deps.timeSpanMins(flown?row.out:row.schedOut,flown?row.in:row.schedIn);
    for(const [i,w] of night.windows.entries()){
      totals.nightHours+=actual[i]/60;
      totals.scheduledNightHours+=scheduled[i]/60;
      if(!minutes[i]||!(duration>0))continue;
      const credit=(Number(primaryMinutes(row))||0)*minutes[i]/duration/60;
      totals.nightCreditHours+=credit;
      if(!w.entry)totals.nightBonus+=credit*(Number(w.percent)||0)/100;
    }
  }
  return totals;
}

// Stable method IDs also identify the independent monthly accumulators.
const tierIds={posTime:'variable.posTime',posFixed:'variable.posFixed',posDistance:'variable.posDistance',time:'paymentTiers',duty:'variable.duty',air:'variable.air',distance:'variable.distance',sector:'variable.sector'};
const methodNames={posTime:'Positioning',time:'Flight',duty:'Duty',air:'Air Time',distance:'Distance',sector:'Sector'};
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
export function primaryMinutes(row){
  const time=row?.payContributions?.find(x=>x.method==='time'||x.method==='posTime');
  return time?contributionValue(row,time):readNumber(row?.credit);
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
  return (row.payContributions||[]).filter(c=>tierIds[c.method]===c.tierId&&c.minutes!=null).map(c=>({
    label:'Credit · '+(c.method==='time'&&row.dutyType!=='Flight'?row.dutyType:methodNames[c.method]),minutes:c.minutes
  }));
}
function primaryRule(row,settings,deps){
  const training=trainingRule(row,deps.pay,deps.groundSubtype?.(row));
  if(training?.basis)return training;
  switch(row.dutyType){
    case 'Flight':return settings.flight;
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
    if(t){
      if(flight&&settings.companyNight.enabled&&!trainingRule(row,pay,deps.groundSubtype?.(row))?.basis){
        const {enabled,percent,scope,countries,airports,from,to,tzRef,utcOffset,applicationRule,includeReturnSector}=settings.companyNight;
        t.premium={enabled,percent,scope,countries,airports,from,to,tzRef,utcOffset,applicationRule,includeReturnSector};
      }
      items.push(t);
    }
  }
  if(flight&&variable.air?.enabled)items.push(timeContribution('air',{...variable.air,basis:'airTime'}));
  if(flight){
    if(variable.distance.enabled)items.push({method:'distance',tierId:tierIds.distance,source:'distanceNm',unit:'NM',basis:variable.distance.basis});
    if(variable.sector.enabled)items.push({method:'sector',tierId:tierIds.sector,source:'sector',unit:'sector'});
  }
  return items;
}

// No tier rates or monthly totals are stored on an Entry.
export function bindContributions(input,previous,settings,deps){
  if(previous?.locked||input.locked||input.creditImported||input.source==='logten'||ABSENCE.has(input.dutyType))return input;
  const row={...input};
  const same=previous&&previous.dutyType===row.dutyType;
  const saved=same&&Array.isArray(previous.payContributions)?previous.payContributions:null;
  const roleChanged=same&&(trainingRole(previous)!==trainingRole(row)||previous.groundDutyType!==row.groundDutyType||
    (row.dutyType==='Standby'&&standbyKindFromEntry(previous)!==standbyKindFromEntry(row)));
  let items=saved||methodsFor(row,settings,deps);
  if(roleChanged&&saved&&saved.some(item=>item.method==='time')){
    const time=methodsFor(row,settings,deps).filter(x=>x.method==='time');
    items=[...time,...saved.filter(x=>x.method!=='time')];
  }
  const manual=row.manualFields?.credit||row.fieldSources?.credit==='manual';
  if(manual)items=items.filter(x=>x.method!=='time'&&x.method!=='posTime');

  const result=[];
  for(const original of items){
    if(!tierIds[original.method]||tierIds[original.method]!==original.tierId)continue;
    const item={...original},field=item.source;
    if(item.source==='distanceNm'){
      const moved=previous&&(previous.dep!==row.dep||previous.arr!==row.arr);
      const auto=previous?.fieldSources?.distanceNm==='calculated'&&!row.manualFields?.distanceNm;
      if(!moved&&row.distanceNm==null&&previous?.distanceNm!=null&&input.fieldSources?.distanceNm!=='manual')row.distanceNm=previous.distanceNm;
      if(auto&&!moved&&(row.distanceNm===previous.distanceNm||row.distanceNm==null||row.distanceNm==='')){
        row.distanceNm=previous.distanceNm;
        row.fieldSources={...row.fieldSources,distanceNm:'calculated'};
        result.push(item);
        continue;
      }
      if(row.distanceNm==null||row.distanceNm===''||(auto&&moved&&row.distanceNm===previous.distanceNm)){
        row.distanceNm=deps.resolveNm(row,item.basis);
        row.fieldSources={...row.fieldSources,distanceNm:'calculated'};
      }else if(!auto||Number(previous.distanceNm)!==Number(row.distanceNm)){
        row.fieldSources={...row.fieldSources,distanceNm:'manual'};
      }
    }else if(item.unit==='min'){
      const pair=sourceClocks[field];
      if(pair&&field!=='totalDuty'&&row[pair[0]]&&row[pair[1]]&&
        (row[field]==null||row[field]===''||previous&&pair.some(k=>row[k]!==previous[k])&&row[field]===previous[field])&&
        !row.manualFields?.[field]&&!row.timeOverrides?.[field]){
        row[field]=deps.timeSpanMins(row[pair[0]],row[pair[1]]);
      }
      if(item.method!=='duty'&&field==='totalDuty'&&row.totalDuty==null&&!row.dutyRootId&&row.onDuty&&row.offDuty&&!row.manualDutyMode){
        row.totalDuty=deps.timeSpanMins(row.onDuty,row.offDuty);
      }
      const value=field==='fixed'?item.minutes:readNumber(row[field]);
      const changed=!saved||!saved.includes(original)||row[field]!==previous[field]||
        (item.premium&&['date','dep','arr','schedOut','schedIn','out','in'].some(k=>row[k]!==previous[k]));
      if(changed){
        delete item.minutes;
        const premium=item.premium&&companyNightApplies(row,item.premium,deps);
        if(field==='fixed'||item.rounding||item.percent!==undefined||premium){
          let n=item.percent===null?null:value;
          if(n!=null&&item.percent!=null)n=n*item.percent/100;
          if(n!=null&&item.rounding)n=applyRounding(n,item.rounding);
          if(n!=null&&premium)n*=1+Number(item.premium.percent)/100;
          item.minutes=n==null?null:wholeMinutes(n);
        }
      }
    }
    result.push(item);
  }
  if(!manual){
    delete row.credit;
    if(row.coreInput?.creditDisplay)row.coreInput={...row.coreInput,creditDisplay:''};
    row.fieldSources={...row.fieldSources,credit:'calculated'};
  }
  row.payContributions=result;
  return row;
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
  const totals={posTime:0,posFixed:0,posDistance:0,posDistanceMissing:false,duty:0,air:0,distance:0,sector:0,distanceMissing:false,methods:[],items:[]};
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
      const value=contributionValue(row,item);
      methods.add(method);
      if(value==null){
        if(method==='distance')totals.distanceMissing=true;
        if(method==='posDistance')totals.posDistanceMissing=true;
        continue;
      }
      seen.add(row.id+'|'+method);
      totals.items.push({id:row.id,method,tierId,value,unit:item.unit});
      // Primary time already flows through the roster credit reader.
      if(method!=='time')totals[method]+=value;
    }
  }
  totals.methods=[...methods];
  return totals;
}
