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
  const row = normalizeStoredTrip(trip || {});
  const q = quantities && quantities.totalPayableMinutes != null ? quantities : null;
  const payable = Number(q?.totalPayableMinutes ?? row.layover ?? 0) || 0;
  return {
    tripId: row.id || '',
    name: row.name || '',
    start: row.start || q?.start || '',
    end: row.end || q?.end || '',
    totalDurationMinutes: Number(q?.totalDurationMinutes ?? row.trip ?? 0) || 0,
    totalPayableMinutes: payable,
    payableUnit: q?.payableUnit || 'hours',
    payableQuantity: Number(q?.payableQuantity ?? (payable / 60)) || 0,
    sendPayableToPayroll: q ? q.sendPayableToPayroll === true : !layoverPayment(row).paidOutsidePayslip,
    paymentMethod: q?.paymentMethod??layoverPayment(row).paymentMethod,
    paidInCash: !!(q?.paidInCash ?? row.paidInCash),
    holiday: !!(q?.holiday ?? row.holiday),
    off: !!(q?.off ?? row.off),
    cashAmount: Number(row.cashAmount || 0) || 0,
    cashCurrency: String(row.cashCurrency || '').toUpperCase(),
    remarks: row.remarks || ''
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
  const storedAllowance = allowance == null
    ? (Number(prior?.allowance) > 0 ? Number(prior.allowance) : 0)
    : (Number(allowance) || 0);
  const storedCurrency = allowanceCurrency == null
    ? (storedAllowance > 0 ? String(prior?.allowanceCurrency || '').toUpperCase() : '')
    : (storedAllowance > 0 ? String(allowanceCurrency || prior?.allowanceCurrency || '').toUpperCase() : '');

  const record=stamp({
    ...prior,
    homeAirport,layoverAirport,
    savedQuantities:q?{deduct:q.deduct,deductionBasis:q.deductionBasis,deductedMinutes:q.deductedMinutes,dutySumMinutes:q.dutySumMinutes,flightSumMinutes:q.flightSumMinutes,
      included:q.included,warnings:q.warnings,zone:q.zone}:null,
    id,
    includedEntryIds:q?.included?.map(a=>a.id)??prior.includedEntryIds,
    base: String(base || prior?.base || '').toUpperCase(),
    name: String(name ?? prior?.name ?? '').toUpperCase(),
    start,
    end,
    trip: q?.totalDurationMinutes ?? prior?.trip ?? 0,
    duty: q?.deductedMinutes ?? prior?.duty ?? 0,
    layover: q?.totalPayableMinutes ?? prior?.layover ?? 0,
    payableUnit:q?.payableUnit, payableQuantity:q?.payableQuantity,
    tierResults:q?.tierResults, allowanceTax:q?.allowanceTax??0,
    allowance: storedAllowance,
    allowanceCurrency: storedCurrency,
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
  return (activities || []).map(activity => ({
    id: activity.id,
    date: activity.date || '',
    dutyType: activity.dutyType || '',
    dep: activity.dep || '',
    arr: activity.arr || '',
    schedBlock: activity.schedBlock, block: activity.block, airTime: activity.airTime,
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
