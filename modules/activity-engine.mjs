/**
 * M03 Activity Engine — operational metrics + replaceable Credit policy facade.
 * Astronomical Night Time (nightMinsForEntry / resolvedNightMins) is NOT Morocco Night Credit.
 * Pay rules (Morocco premium, training credit, positioning cash) live in activity-credit-policy.mjs.
 */

import {createActivityCreditPolicy} from './activity-credit-policy.mjs';

export {createActivityCreditPolicy};

export function createActivityEngine({
  upper,getAirportIndex,zuluDate,tzParts,appSettings,mins,isFlight,dayEntries,scheduleBlockMins,
  timeSpanMins,isSim,isStby,isPositioning,entryTimeOverride,entryFieldIsSource,entryHasTimeValue,
  numericTime,entryBlockMins,controlledDuty,dutyLastId,controlledDutyMinutes,requiresManualDutyControl,
  nightRouteMinutes,endZuluDate,timeGroupSettings,timeGroupKeys,entryManualField,entryFieldSource,
  isManualFlight,knownMulticrewAircraft,entryRoleIsPic,userIsSimTrainer,paySettings,activityRule,
  canonicalDutyType,logtenTimeColumns,creditPolicy=null,creditPolicyOptions=null
}){
  const policy=creditPolicy||createActivityCreditPolicy({
    upper,getAirportIndex,zuluDate,tzParts,appSettings,mins,isFlight,dayEntries,scheduleBlockMins,
    isPositioning,entryTimeOverride,entryFieldIsSource,entryHasTimeValue,numericTime,
    userIsSimTrainer,paySettings,activityRule
  },{...(creditPolicyOptions||{}),flights:creditPolicyOptions?.flights});

  function entryScheduleTotalMins(entry){return entry?.schedOut&&entry?.schedIn?timeSpanMins(entry.schedOut,entry.schedIn):0}
  function resolvedSimulatorTimeMins(entry){
    if(!isSim(entry))return 0;
    const preserveSaved=entryTimeOverride(entry,'simulatorTime')||entryFieldIsSource(entry,'simulatorTime')||entry?.simulatorTimeImported===true;
    if(preserveSaved&&entryHasTimeValue(entry,'simulatorTime'))return numericTime(entry.simulatorTime);
    return entryScheduleTotalMins(entry);
  }
  function entryDutyMins(entry){
    const controlled=controlledDuty(entry);
    if(controlled)return entry.id===(controlled.control.totalDutyAtLast?dutyLastId(controlled):controlled.root.id)?controlledDutyMinutes(controlled.control):0;
    if(requiresManualDutyControl(entry))return 0;
    if(entryTimeOverride(entry,'totalDuty')&&entryHasTimeValue(entry,'totalDuty'))return numericTime(entry.totalDuty);
    if(entryFieldIsSource(entry,'totalDuty')&&entryHasTimeValue(entry,'totalDuty'))return numericTime(entry.totalDuty);
    if(entry?.onDuty&&entry?.offDuty)return timeSpanMins(entry.onDuty,entry.offDuty);
    if(isPositioning(entry)&&entry?.schedOut&&entry?.schedIn)return timeSpanMins(entry.schedOut,entry.schedIn);
    return entryHasTimeValue(entry,'totalDuty')?numericTime(entry.totalDuty):0;
  }
  /** Astronomical night along the route — independent of Morocco Night Credit. */
  function nightMinsForEntry(entry){
    if(!entry?.date||!entry?.out||!entry?.in)return 0;
    const index=getAirportIndex(),dep=index[upper(entry.dep)],arr=index[upper(entry.arr)];if(!dep||!arr)return 0;
    const start=zuluDate(entry.date,entry.out),end=endZuluDate(entry.date,entry.out,entry.in);return nightRouteMinutes(start,end,dep,arr);
  }
  function resolvedNightMins(entry){
    if((entryManualField(entry,'night')||entryFieldSource(entry,'night')==='manual'||entryFieldSource(entry,'night')==='logten'||entry?.source==='logten')&&Object.prototype.hasOwnProperty.call(entry||{},'night'))return numericTime(entry.night)??0;
    if(entryFieldIsSource(entry,'night')&&entryHasTimeValue(entry,'night'))return numericTime(entry.night);
    if(entry.locked&&entryHasTimeValue(entry,'night'))return numericTime(entry.night);
    return nightMinsForEntry(entry);
  }
  function nightValueForPicNight(entry){
    if(entryHasTimeValue(entry,'night'))return numericTime(entry.night)??0;
    return resolvedNightMins(entry);
  }
  // Ground Time is derived on read, including for locked and older flights.
  function groundTimeMinutes(entry){
    if(!isFlight(entry))return null;
    const total=entryBlockMins(entry);
    const air=numericTime(entry.airTime);
    if(total==null||total<=0||air==null||air>total)return null;
    if(air===0&&!(entry.off&&entry.on)&&!entryManualField(entry,'airTime')&&!entryFieldIsSource(entry,'airTime'))return null;
    return total-air;
  }
  function calculatedTimeGroupValue(entry,key,allEntries=null){
    if(key==='groundTime')return groundTimeMinutes(entry);
    const block=entryBlockMins(entry),simulatorTime=resolvedSimulatorTimeMins(entry);
    switch(key){
      case'multiPilot':return isFlight(entry)&&knownMulticrewAircraft(entry)?block:0;
      case'pic':return isFlight(entry)&&entryRoleIsPic(entry)?block:0;
      case'picUS':return isFlight(entry)&&['PICUS','PIC U/S','PIC U/S'].includes(String(entry?.role||'').toUpperCase())?block:0;
      case'sic':return isFlight(entry)&&entry?.instruction!==true&&String(entry?.role||'').toUpperCase()==='SIC'?block:0;
      case'ifrTime':return isFlight(entry)?block:0;
      case'airTime':return entryHasTimeValue(entry,'airTime')?numericTime(entry.airTime):null;
      case'night':return isFlight(entry)?resolvedNightMins(entry):0;
      case'picNight':return isFlight(entry)&&entryRoleIsPic(entry)?nightValueForPicNight(entry):0;
      case'simulatorTime':return simulatorTime;
      case'sfiSfe':return isSim(entry)&&userIsSimTrainer(entry)?simulatorTime:0;
      case'dualGiven':return isFlight(entry)&&entry?.instruction===true?block:0;
      case'dualReceived':return isFlight(entry)?block:0;
      case'groundInstruction':return 0;
      case'stbyTime':return isStby(entry)&&entry?.onDuty&&entry?.offDuty?timeSpanMins(entry.onDuty,entry.offDuty):0;
      case'credit':return policy.creditMinsForEntry(entry);
      case'totalDuty':return entryDutyMins(entry);
      default:return 0;
    }
  }
  function timeGroupFinalValue(entry,key,allEntries=null){
    if(key==='groundTime')return groundTimeMinutes(entry)??0;
    if(key==='block')return entryBlockMins(entry);
    if(key==='airTime')return entryHasTimeValue(entry,key)?numericTime(entry[key]):null;
    if(key==='credit')return policy.creditMinsForEntry(entry);
    if(key==='totalInstrument'){const value=Object.prototype.hasOwnProperty.call(entry||{},key)?entry[key]:entry?.logtenCustom?.totalInstrument;return numericTime(value)??0}
    if(!timeGroupKeys.has(key))return 0;
    if(key==='totalDuty'&&(controlledDuty(entry)||isManualFlight(entry)))return entryDutyMins(entry);
    if((entryManualField(entry,key)||entryFieldSource(entry,key)==='manual')&&Object.prototype.hasOwnProperty.call(entry||{},key))return numericTime(entry[key])??0;
    if((entryFieldSource(entry,key)==='logten'||entry?.source==='logten')&&Object.prototype.hasOwnProperty.call(entry||{},key)&&Object.prototype.hasOwnProperty.call(logtenTimeColumns(),key))return numericTime(entry[key])??0;
    if(entryFieldIsSource(entry,key)&&entryHasTimeValue(entry,key))return numericTime(entry[key]);
    if(key==='sfiSfe'&&entry?.source==='logten'&&entryHasTimeValue(entry,'sfiSfe'))return numericTime(entry.sfiSfe);
    if(key==='dualGiven'&&isFlight(entry)&&entry?.instruction===true)return calculatedTimeGroupValue(entry,key,allEntries);
    if(['sic','picUS'].includes(key)&&(entryFieldSource(entry,key)==='calculated'||timeGroupSettings()[key]?.autoSync===true))return calculatedTimeGroupValue(entry,key,allEntries);
    if(timeGroupSettings()[key]?.autoSync===true)return calculatedTimeGroupValue(entry,key,allEntries);
    if(entryHasTimeValue(entry,key))return numericTime(entry[key]);
    return 0;
  }
  // Invalidate only outputs whose operational inputs changed. This is also used
  // by non-form writers (ACARS and roster corrections).
  function correctedDurations(entry,previous){
    if(entry.locked||previous?.locked)return entry;
    const changed=(...keys)=>keys.some(key=>(entry[key]??'')!==(previous[key]??''));
    const legacyBlockManual=previous&&entryHasTimeValue(previous,'totalFlightTime')&&
      (entryManualField(previous,'totalFlightTime')||entryFieldSource(previous,'totalFlightTime')==='manual')&&
      numericTime(previous.totalFlightTime)===numericTime(previous.block);
    const storedManual=(record,key)=>entryHasTimeValue(record,key)&&
      (entryManualField(record,key)||entryFieldSource(record,key)==='manual');
    const explicitAuto=key=>entryFieldSource(entry,key)==='calculated'&&entry?.manualFields?.[key]===false&&entry?.timeOverrides?.[key]===false&&
      (entryManualField(previous,key)||entryFieldSource(previous,key)==='manual'||key==='block'&&legacyBlockManual);
    const manual=key=>['block','airTime'].includes(key)
      ?storedManual(entry,key)||entryHasTimeValue(entry,key)&&!explicitAuto(key)&&
        (storedManual(previous,key)||key==='block'&&legacyBlockManual)
      :entryManualField(entry,key)||entryFieldSource(entry,key)==='manual';
    const row={...entry,fieldSources:{...entry.fieldSources}};
    let touched=false;
    const put=(key,value)=>{
      if(manual(key))return;
      row[key]=value;
      row.fieldSources[key]='calculated';
      touched=true;
    };
    if(isFlight(row)&&(!previous||changed('off','on','dutyType')||explicitAuto('airTime')||changed('airTime')&&!entryHasTimeValue(entry,'airTime')))
      put('airTime',row.off&&row.on?timeSpanMins(row.off,row.on):null);
    if(isFlight(row)&&(!previous||changed('out','in','dutyType')||explicitAuto('block')||changed('block')&&!entryHasTimeValue(entry,'block')))
      put('block',row.out&&row.in?timeSpanMins(row.out,row.in):null);
    if(!previous)return touched?row:entry;
    const schedule=changed('schedOut','schedIn','dutyType');
    if(schedule)put('schedBlock',entryScheduleTotalMins(row));
    if(isSim(row)&&schedule&&!manual('simulatorTime')){
      put('simulatorTime',entryScheduleTotalMins(row));
      delete row.simulatorTimeImported;
    }
    if(isFlight(row)){
      const blockChanged=changed('out','in','dutyType');
      const airChanged=changed('off','on','dutyType');
      if(blockChanged||changed('block')){
        const groups=timeGroupSettings();
        for(const key of ['pic','sic','picUS','multiPilot','ifrTime','dualReceived','dualGiven']){
          if(groups[key]?.autoSync===true||key==='dualGiven'&&row.instruction===true)
            put(key,calculatedTimeGroupValue(row,key));
        }
      }
      if(blockChanged||changed('dep','arr','date'))put('night',nightMinsForEntry(row));
      if(blockChanged||airChanged||changed('airTime','block')){
        row.groundTime=groundTimeMinutes(row);
        row.fieldSources.groundTime='calculated';
        touched=true;
      }
    }
    if(changed('onDuty','offDuty')&&!entry.dutyRootId&&!entry.dutyControl&&!requiresManualDutyControl(entry)){
      const duration=row.onDuty&&row.offDuty?timeSpanMins(row.onDuty,row.offDuty):null;
      put('totalDuty',duration);
      if(isStby(row))put('stbyTime',duration);
    }
    return touched?row:entry;
  }
  function calculateActivityMetrics(f,allEntries=null){
    const dutyType=canonicalDutyType(f?.dutyType||'Flight'),flight=dutyType==='Flight',sim=dutyType==='Simulator';
    const schedBlock=entryScheduleTotalMins(f),block=entryBlockMins(f);
    const flightMins=flight?timeGroupFinalValue(f,'airTime'):null;
    const simulatorTime=sim?resolvedSimulatorTimeMins(f):0;
    const totalDuty=entryDutyMins(f);
    const credit=policy.creditMinsForEntry({...f,dutyType});
    return{dutyType,schedBlock,block,airTime:flightMins,simulatorTime,totalDuty,credit};
  }

  return {
    creditPolicy:policy,
    isMoroccoCode:policy.isMoroccoCode,
    creditMinsForEntry:policy.creditMinsForEntry,
    positioningCashEligible:policy.positioningCashEligible,
    entryScheduleTotalMins,
    resolvedSimulatorTimeMins,
    entryDutyMins,
    nightMinsForEntry,
    resolvedNightMins,
    correctedDurations,
    calculatedTimeGroupValue,
    timeGroupFinalValue,
    calculateActivityMetrics
  };
}
