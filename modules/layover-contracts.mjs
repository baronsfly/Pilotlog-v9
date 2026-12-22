import {layoverPayment} from './layover-settings.mjs';
/**
 * Layover LEGO public contracts (§07).
 * Layover ↔ Payroll (amounts), Persistence/Sync (trips key), Core (included activities).
 */

import {normalizeStoredTrip} from './universal-payroll.mjs';

/** Persistence trips key (Main `TRIPS_KEY`): pilotlog7_trips_v1 — single collection name. */
/**
 * Historical amount freeze removed — old layovers are fully editable.
 * Kept as a no-op export so callers compile; always false.
 */
export function isHistoricalLayover(_tripOrStart){
  return false;
}

/**
 * OUT → Payroll: quantities + flags only. Payroll owns money.
 */
export function toPayrollLayoverInput(trip, quantities){
  const q=quantities;
  return {
    tripId:trip.id||'',name:trip.name||'',start:q.start,end:q.end,
    totalDurationMinutes:q.totalDurationMinutes,totalPayableMinutes:q.totalPayableMinutes,
    payableUnit:q.payableUnit,payableQuantity:q.payableQuantity,
    sendPayableToPayroll:q.sendPayableToPayroll,paymentMethod:q.paymentMethod,
    paidInCash:q.paidInCash,holiday:q.holiday,off:q.off,
    cashAmount:q.cashAmount,cashCurrency:q.cashCurrency,remarks:trip.remarks||''
  };
}

// The same fields feed the views, monthly aggregation and the existing write path.
export function layoverResultFields(q,allowance,allowanceCurrency){
  const amount=Number(allowance)||0;
  return {
    trip:q.totalDurationMinutes,duty:q.deductedMinutes,layover:q.totalPayableMinutes,
    payableUnit:q.payableUnit,payableQuantity:q.payableQuantity,
    tierResults:q.tierResults,allowanceTax:q.allowanceTax??0,
    allowance:amount,allowanceCurrency:amount>0?String(allowanceCurrency||'').toUpperCase():''
  };
}

/**
 * Persistence contract: 16.12 field names on pilotlog7_trips_v1.
 */
export function toPersistedTripRecord({
  existing = null,
  id,
  base,
  name,
  start,
  end,
  remarks = '',
  homeAirport = '',layoverAirport = '',
  cashAmount = 0,
  cashCurrency = '',
  allowance = null,
  allowanceCurrency = null,
  quantities,
  stamp = (row) => row
} = {}){
  const prior = normalizeStoredTrip(existing || {});
  const q = quantities;
  const payment=layoverPayment({...q,cashAmount,cashCurrency});
  delete prior.notReceived;
  const record=stamp({
    ...prior,
    homeAirport,layoverAirport,
    id,
    includedEntryIds:q.included.map(a=>a.id),
    base: String(base || prior?.base || '').toUpperCase(),
    name: String(name ?? prior?.name ?? '').toUpperCase(),
    start,
    end,
    ...layoverResultFields(q,allowance,allowanceCurrency),
    ...payment,
    holiday: !!q?.holiday,
    off: !!q?.off,
    remarks: String(remarks || '').trim()
  });
  if(!existing){
    const createdAt=record._updatedAt||new Date().toISOString();
    return {...record,createdAt};
  }
  return record;
}

/**
 * IN from Core: included activities for deduction display / calc.
 */
export function fromCoreIncludedActivities(activities = []){
  return (activities || []).filter(a=>a&&!a._deleted&&!a.rosterHidden&&a.activityStatus!=='DRAFT').map(activity => ({
    id: activity.id,
    date: activity.date || '',flightNo:activity.flightNo||'',
    dutyType: activity.dutyType || '',
    dep: activity.dep || '',
    arr: activity.arr || '',
    schedBlock: activity.schedBlock, airTime: activity.airTime,
    // 'block' is the existing Settings key for Total Flight Time.
    block: Object.hasOwn(activity,'totalFlightTime')?activity.totalFlightTime:activity.block,
    totalDuty: activity.totalDuty, dutyRootId: activity.dutyRootId, dutyControl: activity.dutyControl,
    sim: activity.sim, locked: activity.locked,
    out: activity.out || '',
    in: activity.in || '',
    onDuty: activity.onDuty || '',
    offDuty: activity.offDuty || '',
    schedOut: activity.schedOut || '',
    schedIn: activity.schedIn || ''
  }));
}
