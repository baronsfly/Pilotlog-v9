/**
 * Layover quantity engine (§02 articulation).
 * Times and countable units only — never money, FX, or tax.
 */

import {normalizeLayoverSettings} from './layover-settings.mjs';

function asUtcMs(value){
  if(value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : NaN;
  const text = String(value || '').trim();
  if(!text) return NaN;
  const iso = /Z$|[+-]\d{2}:\d{2}$/.test(text) ? text : `${text}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : NaN;
}

function addUtcDays(isoDate, days){
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function localParts(ms, utcOffsetHours){
  const shifted = new Date(ms + utcOffsetHours * 3600000);
  const y = shifted.getUTCFullYear();
  const mo = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const h = shifted.getUTCHours();
  const mi = shifted.getUTCMinutes();
  return {date: `${y}-${mo}-${d}`, hour: h, minute: mi, minutesOfDay: h * 60 + mi};
}

function countCalendarDays(startMs, endMs, utcOffsetHours){
  if(!(endMs > startMs)) return 0;
  const first = localParts(startMs, utcOffsetHours).date;
  // Inclusive local start/end dates; end exactly on midnight belongs to previous local day.
  const last = localParts(endMs - 1, utcOffsetHours).date;
  let n = 0;
  for(let date = first; date <= last; date = addUtcDays(date, 1)) n += 1;
  return n;
}

function countHours24Blocks(totalMinutes){
  return Math.max(0, Math.floor(Math.max(0, totalMinutes) / 1440));
}

function countLocalMidnights(startMs, endMs, utcOffsetHours){
  if(!(endMs > startMs)) return {nights: 0};
  const startDate = localParts(startMs, utcOffsetHours).date;
  const endDate = localParts(endMs, utcOffsetHours).date;
  let nights = 0;
  for(let date = addUtcDays(startDate, 1); date <= endDate; date = addUtcDays(date, 1)){
    const [y, m, d] = date.split('-').map(Number);
    const midnightMs = Date.UTC(y, m - 1, d, 0, 0) - utcOffsetHours * 3600000;
    if(midnightMs > startMs && midnightMs <= endMs) nights += 1;
  }
  return {nights};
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
  }else if(cfg.paidBy === 'days'){
    payableUnit = 'days';
    if(cfg.dayBasis === 'hours24'){
      payableQuantity = countHours24Blocks(totalDurationMinutes);
    }else{
      payableQuantity = countCalendarDays(startMs, endMs, 0);
    }
    totalPayableMinutes = Math.round(payableQuantity * 1440);
  }else if(cfg.paidBy === 'nights'){
    payableUnit = 'nights';
    const night = countLocalMidnights(startMs, endMs, 0);
    payableQuantity = night.nights || 0;
    totalPayableMinutes = Math.round(payableQuantity * 1440);
  }

  const notReceived = cfg.enableNotReceived && flags.notReceived === true;
  const paidInCash = cfg.enablePaidInCash && flags.paidInCash === true;
  const holiday = flags.holiday === true;
  const off = flags.off === true;

  // Time stays visible even when excluded from Payroll (§02 Not Received / Paid in Cash).
  const sendPayableToPayroll = cfg.enabled && !pending && !notReceived && !paidInCash;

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
    sendPayableToPayroll,
    notReceived,
    paidInCash,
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
    return `${n} ${n === 1 ? 'Day' : 'Days'}`;
  }
  if(quantities.payableUnit === 'nights'){
    const n = quantities.payableQuantity;
    return `${n} ${n === 1 ? 'Night' : 'Nights'}`;
  }
  const mins = Math.max(0, Math.round(Number(quantities.totalPayableMinutes) || 0));
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
}

export function formatDurationText(minutes){
  const mins = Math.max(0, Math.round(Number(minutes) || 0));
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
}
