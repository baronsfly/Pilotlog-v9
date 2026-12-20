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
  const basis=cfg.deductionBasis;
  const pending=cfg.enabled && cfg.paidBy==='hours' && basis==='choose';
  if(pending)warnings.push('Choose a deduction in Layover Settings.');
  const groups=new Map();
  const included=(activities||[]).map(activity=>{
    const {id,date,dutyType,dep,arr}=activity;
    const row={id,date,dutyType,dep,arr,dutyMinutes:0,flightMinutes:0,deducted:0};
    if(cfg.deduct.duty || (cfg.deduct.flight && (helpers.isFlight?.(activity) ?? (!dutyType || dutyType==='Flight')))){
      const key=(cfg.deduct.duty && activity.dutyRootId)||id||activity;
      const value=activity[basis];
      const valid=value!=null && value!=='' && Number.isFinite(Number(value)) && Number(value)>=0;
      const prior=groups.get(key);
      // The root and last leg may share an ID with a zero placeholder on one leg.
      if(!prior || (valid && !prior.minutes)) groups.set(key,{activity,row,minutes:valid?Number(value):null});
    }
    return row;
  });
  let selectedSum=0;
  for(const {activity,row,minutes} of groups.values()){
    if(minutes===null){
      warnings.push([row.date,row.dep,row.arr,cfg.deduct.label,'missing'].filter(Boolean).join(' '));
      continue;
    }
    if(cfg.deduct.duty){
      const from=helpers.dutyStartMs?.(activity), to=helpers.dutyEndMs?.(activity);
      if((from!=null && from<startMs)||(to!=null && to>endMs))warnings.push('Duty outside layover window');
      row.dutyMinutes=minutes;
    }else row.flightMinutes=minutes;
    row.deducted=minutes;
    selectedSum+=minutes;
  }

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
