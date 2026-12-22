/**
 * Layover quantity engine (§02 articulation).
 * Times and countable units only — never money, FX, or tax.
 */

import {normalizeLayoverSettings,layoverPayment,layoverClockMinutes,layoverWindowError} from './layover-settings.mjs';

function asUtcMs(value){
  if(value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : NaN;
  const text = String(value || '').trim();
  if(!text) return NaN;
  const iso = /Z$|[+-]\d{2}:\d{2}$/.test(text) ? text : `${text}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : NaN;
}

// Map each constant-offset part of the trip onto the local calendar.
// Keep elapsed overlap keyed by the date on which the window starts.
function calendarQuantity(start,end,cfg,zone){
  if(cfg.paidBy==='days'&&cfg.dayBasis==='hours24'){
    const days=(end-start)/86400000;
    return cfg.dayRounding==='proportional'?days:cfg.dayRounding==='up'?Math.ceil(days):Math.floor(days);
  }
  const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',
    day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  function offset(ms){
    const v=Object.fromEntries(fmt.formatToParts(ms).map(p=>[p.type,p.value]));
    return Date.UTC(+v.year,+v.month-1,+v.day,+v.hour,+v.minute,+v.second)-Math.floor(ms/1000)*1000;
  }
  const day=86400000,overlaps=new Map();
  const from=layoverClockMinutes(cfg.nightFrom),to=layoverClockMinutes(cfg.nightTo);
  const windowed=cfg.paidBy==='nights'&&from!=null&&to!=null;
  const length=windowed?((to-from+1440)%1440)*60000:day;
  function accumulate(a,b){
    if(cfg.paidBy==='nights'&&!windowed){
      for(let t=(Math.floor(a/day)+1)*day;t<=b;t+=day)overlaps.set(t,1);
      return;
    }
    const shift=windowed?from*60000:0;
    for(let t=Math.floor((a-shift)/day)*day+shift;t<b;t+=day){
      const ms=Math.min(b,t+length)-Math.max(a,t);
      if(ms>0)overlaps.set(t,(overlaps.get(t)||0)+ms);
    }
  }
  for(let a=start;a<end;){
    const delta=offset(a);
    let b=Math.min(a+day,end);
    if(offset(b-1)!==delta){
      let lo=a,hi=b-1;
      while(hi-lo>1){
        const mid=Math.floor((lo+hi)/2);
        if(offset(mid)===delta)lo=mid;else hi=mid;
      }
      b=hi;
    }
    accumulate(a+delta,b+delta);
    a=b;
  }
  const minimum=windowed?layoverClockMinutes(cfg.minOverlap)*60000:0;
  return [...overlaps.values()].filter(ms=>ms>=minimum).length;
}

// One allocation per duty or flight. The total is taken from the very rows
// passed to the detail view, including when a duty spans midnight.
function deductionRows(activities,cfg,helpers,startMs,endMs,warnings){
  const included=[],rowsById=new Map(),groups=new Map();
  const duty=cfg.deduct.duty;
  const addRow=activity=>{
    const {id,date,dutyType,dep,arr}=activity;
    const row={id,date,dutyType,dep,arr,dutyMinutes:0,flightMinutes:0,deducted:0};
    included.push(row);
    if(id)rowsById.set(id,row);
    return row;
  };
  for(const activity of activities){
    if(!activity||activity._deleted||activity.rosterHidden||activity.activityStatus==='DRAFT')continue;
    if(activity.id&&rowsById.has(activity.id))continue;
    const row=addRow(activity);
    if(!duty){
      if(!cfg.deduct.flight)continue;
      const flight=helpers.isFlight?.(activity)??(!activity.dutyType||activity.dutyType==='Flight');
      if(!flight)continue;
    }
    const control=activity.dutyControl;
    if(duty&&control&&control.state!=='CLOSED')continue;
    const key=duty?(activity.dutyRootId||control?.startEntryId||control?.memberIds?.[0]||control?.id||activity.id||activity):activity.id||activity;
    let group=groups.get(key);
    if(!group){
      group={activity,row,endId:null};
      groups.set(key,group);
    }
    if(duty){
      group.endId=control?.endEntryId||control?.memberIds?.at(-1)||(activity.offDuty?activity.id:group.endId);
      if(group.endId===activity.id||(!group.endId&&Number(activity.totalDuty)>0)){
        group.activity=activity;
        group.row=row;
      }
    }
  }
  for(const {activity,row,endId} of groups.values()){
    let source=activity,target=row;
    if(duty&&endId&&endId!==activity.id){
      // A duty can finish outside the layover. Read its closing Entry once
      // and keep the full duration, without clipping it at the window edge.
      source=helpers.entryById?.(endId);
      if(!source||source._deleted||source.rosterHidden||source.activityStatus==='DRAFT')continue;
      target=rowsById.get(endId);
    }
    const minutes=Number(source[cfg.deductionBasis]);
    if(!Number.isFinite(minutes)||minutes<=0)continue;
    if(!target)target=addRow(source);
    if(duty){
      const from=helpers.dutyStartMs?.(activity),to=helpers.dutyEndMs?.(activity);
      if((from!=null&&from<startMs)||(to!=null&&to>endMs))warnings.push('Duty outside layover window');
      target.dutyMinutes=minutes;
      target.dutyEndId=source.id;
    }else target.flightMinutes=minutes;
    target.deducted=minutes;
  }
  return {included,selectedSum:included.reduce((sum,row)=>sum+row.deducted,0)};
}

/**
 * Compute layover quantities from start/end, settings, and included Core activities.
 */
export function computeLayoverQuantities({
  start,
  end,
  settings,
  activities = [],
  flags = {},
  helpers = {}
} = {}){
  const startMs = asUtcMs(start);
  const endMs = asUtcMs(end);
  if(!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs){
    return null;
  }
  const cfg = normalizeLayoverSettings(settings);
  const warnings = [];
  const totalDurationMinutes = Math.round((endMs - startMs) / 60000);
  const pending=cfg.enabled && cfg.paidBy==='hours' && cfg.deductionBasis==='choose';
  if(pending)warnings.push('Choose a deduction in Layover Settings.');
  const {included,selectedSum}=deductionRows(activities,cfg,helpers,startMs,endMs,warnings);

  let payableUnit = 'hours';
  let payableQuantity = 0;
  let totalPayableMinutes = totalDurationMinutes;
  let deductedMinutes = 0;

  let paymentError='',zone='UTC';
  if(cfg.paidBy === 'hours'){
    deductedMinutes = selectedSum;
    totalPayableMinutes = Math.max(0, totalDurationMinutes - deductedMinutes);
    if(deductedMinutes > totalDurationMinutes) warnings.push('deductionExceedsTrip');
    payableUnit = 'hours';
    payableQuantity = totalPayableMinutes / 60;
  }else if(!cfg.enabled){
    payableUnit = 'hours';
    payableQuantity = totalDurationMinutes / 60;
    totalPayableMinutes = totalDurationMinutes;
  }else{
    payableUnit=cfg.paidBy;
    paymentError=layoverWindowError(cfg);
    if(cfg.timeReference!=='utc'&&!(cfg.paidBy==='days'&&cfg.dayBasis==='hours24')){
      const home=cfg.timeReference==='home';
      const code=home?flags.homeAirport:flags.layoverAirport;
      zone=code&&helpers.zoneForAirport?.(code);
      if(!zone)paymentError=home?'Select a valid home base airport.':'Enter a valid layover airport.';
    }
    if(!paymentError){
      try{payableQuantity=calendarQuantity(startMs,endMs,cfg,zone)}
      catch{paymentError='Airport time zone unavailable.'}
    }
    if(paymentError)warnings.push(paymentError);
    totalPayableMinutes=Math.round(payableQuantity*1440);
  }

  const payment=layoverPayment(flags);
  const holiday = flags.holiday === true;
  const off = flags.off === true;

  const sendPayableToPayroll=cfg.enabled&&!pending&&!payment.paidOutsidePayslip;

  return {
    engine: 'layover-lego',
    start,
    end,
    totalDurationMinutes,
    deductionBasis:cfg.deductionBasis,
    deduct: cfg.deduct,
    dutySumMinutes: cfg.deduct.duty?selectedSum:0,
    flightSumMinutes: cfg.deduct.flight?selectedSum:0,
    deductedMinutes,
    totalPayableMinutes,
    payableUnit,
    payableQuantity,
    sendPayableToPayroll,zone,paymentError,
    ...payment,
    holiday,
    off,
    offAllowanceEnabled: cfg.offAllowance.enabled,
    holidayAllowanceEnabled: cfg.holidayAllowance.enabled,
    included,
    warnings: [...new Set(warnings)],
    // 16.12 quantity field mirrors
    tripMinutes: totalDurationMinutes,
    dutyMinutes: deductedMinutes,
    layoverMinutes: totalPayableMinutes
  };
}

export function formatPayableText(quantities){
  if(!quantities) return '';
  if(quantities.payableUnit === 'days'){
    const n = quantities.payableQuantity;
    return `${Number(Number(n).toFixed(4))} ${n === 1 ? 'Day' : 'Days'}`;
  }
  if(quantities.payableUnit === 'nights'){
    const n = quantities.payableQuantity;
    return `${Number(Number(n).toFixed(4))} ${n === 1 ? 'Night' : 'Nights'}`;
  }
  const mins = Math.max(0, Math.round(Number(quantities.totalPayableMinutes) || 0));
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
}

export function formatDurationText(minutes){
  const mins = Math.max(0, Math.round(Number(minutes) || 0));
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
}
