import {layoverPayment} from './layover-settings.mjs';
/**
 * Layover LEGO facade — one write path, one calc engine, one final quantity value.
 * Screens are read-only consumers; Payroll supplies money via stub/adapter.
 */

import {normalizeLayoverSettings, layoverFormVisibility, applyLayoverSettingsToPayrollConfig} from './layover-settings.mjs';
import {layoverBreakdown, computeLayoverQuantities, formatPayableText, formatDurationText} from './layover-quantities.mjs';
import {
  isHistoricalLayover,
  toPayrollLayoverInput,
  toPersistedTripRecord,
  fromCoreIncludedActivities
} from './layover-contracts.mjs';
import {normalizeStoredTrip, projectPayrollLayoverAmount} from './universal-payroll.mjs';
import {
  resolveLayoverDisplay,
  mainLayoverCard,
  detailsLayoverView,
  includedEntriesView,
  pdfLayoverRows,
  addLayoverProjectionView
} from './layover-views.mjs';

export {
  normalizeLayoverSettings,
  layoverFormVisibility,
  applyLayoverSettingsToPayrollConfig,
  computeLayoverQuantities,
  formatPayableText,
  formatDurationText,
  isHistoricalLayover,
  toPayrollLayoverInput,
  toPersistedTripRecord,
  resolveLayoverDisplay,
  mainLayoverCard,
  detailsLayoverView,
  includedEntriesView,
  pdfLayoverRows
};

export function stubPayrollLayoverAmount(payrollInput, settings){
  const cfg=normalizeLayoverSettings(settings, {currency: settings?.currency});
  return projectPayrollLayoverAmount({
    config: {currency: cfg.currency, layover: applyLayoverSettingsToPayrollConfig({currency: cfg.currency}, cfg).layover},
    input: payrollInput
  });
}

/**
 * Wire-time factory used by the app shell.
 * helpers provide Core clocks; settings/currency/readTrips come from DB.
 */
export function createLayoverEngine({
  settings,
  currency,
  readTrips,
  listIncludedActivities,
  entryById,
  dutyStartMs,
  zoneForAirport,
  dutyEndMs,
  isFlight,
  stamp
} = {}){
  const helpers = {
    entryById,
    zoneForAirport,
    dutyStartMs,
    dutyEndMs,
    isFlight
  };

  function currentSettings(){
    return normalizeLayoverSettings(typeof settings === 'function' ? settings() : settings, {
      currency: typeof currency === 'function' ? currency() : currency
    });
  }

  function includedForWindow(start, end){
    try{
      const rows = typeof listIncludedActivities === 'function' ? listIncludedActivities(start, end) : [];
      return fromCoreIncludedActivities(rows);
    }catch(error){
      console.error('layover includedForWindow failed', error);
      return [];
    }
  }

  function calculate(start, end, flags = {}, activities = null){
    try{
      const cfg = currentSettings();
      const acts = activities || includedForWindow(start, end);
      const effectiveFlags={...flags,...layoverPayment(flags)};
      const {tiers,...common}=cfg;
      const parts=[];
      for(const [index,tier] of (tiers.length?tiers:[{}]).entries()){
        const settings={...common,...tier};
        const q=computeLayoverQuantities({start,end,settings,activities:acts,flags:effectiveFlags,helpers});
        if(!q)return null;
        const input=toPayrollLayoverInput({start,end,...effectiveFlags},q);
        // Cash and common allowances belong to the trip, not each tariff.
        if(index)Object.assign(input,{off:false,holiday:false,cashAmount:0});
        const money=stubPayrollLayoverAmount(input,settings);
        parts.push({q,money});
      }
      const quantities={...parts[0].q,paymentError:parts.find(p=>p.q.paymentError)?.q.paymentError||'',warnings:[...new Set(parts.flatMap(p=>p.q.warnings))]};
      const total=key=>parts.reduce((sum,p)=>sum+Math.round((p.money[key]||0)*100),0)/100;
      const payrollAmount={...parts[0].money,amount:total('amount'),tax:total('tax'),
        components:parts.flatMap(p=>p.money.components)};
      quantities.allowanceTax=payrollAmount.tax;
      if(parts.length>1)quantities.tierResults=parts.map(({q,money})=>({
        unit:q.payableUnit,quantity:q.payableQuantity,zone:q.zone,text:formatPayableText(q),
        deduction:q.deduct.label,deductionBasis:q.deductionBasis,minutes:q.deductedMinutes,
        included:q.included.filter(row=>row.deducted>0).map(({id,deducted,dutyEndId})=>({id,deducted,dutyEndId})),
        amount:money.amount,tax:money.tax
      }));
      return {quantities,payrollAmount,settings:cfg,projection:addLayoverProjectionView(quantities,payrollAmount,{currency:cfg.currency})};
    }catch(error){
      console.error('layover calculate failed', error);
      throw error;
    }
  }

  function preview(start,end,flags,existing,activities){
    const old=existing&&normalizeStoredTrip(existing);
    const payment=layoverPayment(flags);
    const previous=old&&layoverPayment(old);
    const unchanged=old&&String(old.start).slice(0,16)===start&&String(old.end).slice(0,16)===end&&
      !!old.holiday===!!flags.holiday&&!!old.off===!!flags.off&&
      (old.layoverAirport||'')===(flags.layoverAirport||'')&&
      (old.homeAirport||flags.homeAirport||'')===(flags.homeAirport||'')&&
      payment.paidOutsidePayslip===previous.paidOutsidePayslip;
    if(old&&(old.locked||unchanged)){
      const chosen=old.locked?previous:payment;
      const quantities={...old.savedQuantities,totalDurationMinutes:old.trip,totalPayableMinutes:old.layover,
        payableUnit:old.payableUnit||'hours',payableQuantity:old.payableQuantity??old.layover/60,
        tierResults:old.tierResults,holiday:old.holiday,off:old.off,...chosen};
      const payrollAmount={amount:chosen.paidOutsidePayslip?0:old.allowance,currency:old.allowanceCurrency,
        outOfPayrollAmount:chosen.cashAmount,outOfPayrollCurrency:chosen.cashCurrency};
      return {preserved:true,quantities,payrollAmount,projection:addLayoverProjectionView(quantities,payrollAmount)};
    }
    return calculate(start,end,flags,activities);
  }

  function buildRecord(input){
    try{
      if(input.existing?.locked)throw new Error('This Layover is locked.');
      const result=preview(input.start,input.end,input,input.existing,input.activities);
      if(!result)return null;
      if(result.quantities.paymentError)throw new Error(result.quantities.paymentError);
      if(result.preserved){
        const row={...input.existing,...layoverPayment(input),name:input.name,remarks:input.remarks};
        delete row.notReceived;
        return stamp?stamp(row):row;
      }
      return toPersistedTripRecord({
        existing: input.existing || null,
        id: input.id,
        base: input.base,
        homeAirport:input.homeAirport,layoverAirport:input.layoverAirport,
        name: input.name,
        start: input.start,
        allowance: result.payrollAmount && Number.isFinite(Number(result.payrollAmount.amount)) ? Number(result.payrollAmount.amount) : null,
        allowanceCurrency: result.payrollAmount?.currency ?? null,
        end: input.end,
        remarks: input.remarks,
        cashAmount: result.quantities.cashAmount,
        cashCurrency: result.quantities.cashCurrency,
        quantities: result.quantities,
        stamp: stamp || ((row) => row)
      });
    }catch(error){
      console.error('layover buildRecord failed', error);
      throw error;
    }
  }

  // Called only for an actual edit intersecting this trip. The form's
  // unchanged shortcut applies to remarks/payment edits, never to this path.
  function refreshForActivities(trip,activities){
    if(trip.locked||!trip.start||!trip.end)return trip;
    const flags={...trip,...layoverPayment(trip)};
    const updated=calculate(trip.start,trip.end,flags,activities);
    if(!updated)return trip;
    const {settings,quantities:q,payrollAmount:money}=updated;
    if(!settings.enabled||q.paymentError||settings.tiers.some(t=>t.deductionBasis==='choose'))return trip;
    const priced=settings.tiers.every(t=>t.rate!=null);
    return toPersistedTripRecord({
      ...trip,existing:trip,quantities:q,allowance:priced?money.amount:null,
      allowanceCurrency:priced?(money.currency||settings.currency):null
    });
  }

  function listSaved(){
    const trips = typeof readTrips === 'function' ? readTrips() : [];
    return (trips || []).filter(Boolean).map(normalizeStoredTrip).sort((a, b) => String(b.start).localeCompare(String(a.start)));
  }

  function mainCards(nameOf){
    const cfg = currentSettings();
    return listSaved().map(trip => mainLayoverCard(trip, {
      name: typeof nameOf === 'function' ? nameOf(trip) : trip.name,
      currency: cfg.currency,
      rate: cfg.rate
    }));
  }

  return {
    currentSettings,
    formVisibility: () => layoverFormVisibility(currentSettings()),
    calculate,
    preview,
    buildRecord,
    refreshForActivities,
    listSaved,
    mainCards,
    details: (trip, name) => {
      const cfg = currentSettings();
      return detailsLayoverView(trip, {name, currency: cfg.currency, rate: cfg.rate});
    },
    breakdown(trip,activities){
      const detail=layoverBreakdown(trip,activities,currentSettings(),helpers);
      return {...detail,entries:includedEntriesView(detail.entries)};
    },
    included: (entries, quantities) => includedEntriesView(entries, quantities),
    pdfRows: (trips) => {
      const cfg = currentSettings();
      return pdfLayoverRows(trips, {currency: cfg.currency, rate: cfg.rate});
    },
    isHistorical: isHistoricalLayover,
    // Compatibility names used while MAIN is rewired
    calculateTripMetrics(start, end, flags){
      const result = calculate(start, end, flags && typeof flags === 'object' ? flags : {});
      if(!result) return null;
      const q = result.quantities;
      const money = result.payrollAmount;
      return {
        engine: 'layover-lego',
        start,
        end,
        trip: q.totalDurationMinutes,
        tripMinutes: q.totalDurationMinutes,
        duty: q.deductedMinutes,
        deductedMinutes: q.deductedMinutes,
        layover: q.totalPayableMinutes,
        paidLayoverMinutes: q.totalPayableMinutes,
        payableUnit: q.payableUnit,
        payableQuantity: q.payableQuantity,
        components: result.projection.rows?.filter(r => r.label === 'Total Payable Time' || r.label === 'Calculated Amount').map(r => ({
          key: r.label,
          label: r.label,
          quantityText: r.value,
          gross: r.money ? Number(String(r.money).split(' ')[0]) : null
        })) || [],
        grossTotal: money?.amount ?? null,
        currency: money?.currency || currentSettings().currency,
        warnings: q.warnings,
        allowance: money?.amount || 0,
        quantities: q,
        payrollAmount: money
      };
    },
    calculateSavedTripProjection(trip){
      return trip ? {...trip} : null;
    },
    calculateSavedTripProjections(trips){
      return (trips || listSaved()).map(t => ({...t})).filter(Boolean);
    }
  };
}
