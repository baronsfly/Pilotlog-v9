import {layoverPayment} from './layover-settings.mjs';
/**
 * Layover LEGO facade — one write path, one calc engine, one final quantity value.
 * Screens are read-only consumers; Payroll supplies money via stub/adapter.
 */

import {normalizeLayoverSettings, layoverFormVisibility, applyLayoverSettingsToPayrollConfig} from './layover-settings.mjs';
import {computeLayoverQuantities, formatPayableText, formatDurationText} from './layover-quantities.mjs';
import {
  isHistoricalLayover,
  toPayrollLayoverInput,
  toPersistedTripRecord,
  layoverResultFields,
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
  activitySnapshot,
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

  // Share one result across the list, detail and Payroll for the same Core
  // snapshot. The cache contains no amounts or deductions from stored trips.
  const computed=new Map();
  let snapshot;
  function calculate(start,end,flags={},activities=null,cfg=currentSettings()){
    try{
      const effectiveFlags={...flags,...layoverPayment(flags)};
      const source=activitySnapshot?.();
      if(source!==snapshot){
        computed.clear();
        snapshot=source;
      }
      const cacheable=source&&activities==null&&flags.id;
      const key=cacheable&&JSON.stringify([start,end,cfg,flags.off,flags.holiday,
        flags.homeAirport,flags.layoverAirport,effectiveFlags.paymentMethod,
        effectiveFlags.cashAmount,effectiveFlags.cashCurrency]);
      const cached=cacheable&&computed.get(flags.id);
      if(cached&&cached.key===key)return cached.result;
      const acts=fromCoreIncludedActivities(activities??listIncludedActivities?.(start,end)??[]);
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
      if(parts.length>1){
        const entries=new Map(quantities.included.map(row=>[row.id,row]));
        for(const {q} of parts.slice(1)){
          for(const row of q.included)if(!entries.has(row.id))entries.set(row.id,row);
        }
        quantities.included=[...entries.values()];
      }
      quantities.quantityText=quantities.tierResults?.map(t=>t.text).join(' + ')||formatPayableText(quantities);
      const result={quantities,payrollAmount,settings:cfg,activities:acts,
        projection:addLayoverProjectionView(quantities,payrollAmount,{currency:cfg.currency})};
      if(cacheable&&!quantities.paymentError)computed.set(flags.id,{key,result});
      return result;
    }catch(error){
      console.error('layover calculate failed', error);
      throw error;
    }
  }

  function preview(start,end,flags,existing,activities){
    return calculate(start,end,{...flags,id:existing?.id},activities);
  }

  function recordFor(input,result,writeStamp){
    const {quantities:q,payrollAmount:money}=result;
    return toPersistedTripRecord({
      ...input,quantities:q,allowance:money.amount,allowanceCurrency:money.currency,
      cashAmount:q.cashAmount,cashCurrency:q.cashCurrency,stamp:writeStamp
    });
  }

  function buildRecord(input){
    if(input.existing?.locked)throw new Error('This Layover is locked.');
    const result=calculate(input.start,input.end,input,input.activities);
    if(!result)return null;
    if(result.quantities.paymentError)throw new Error(result.quantities.paymentError);
    return recordFor(input,result,stamp);
  }

  // Only a local operational change uses the existing trip write path.
  function refreshForActivities(trip,activities){
    if(trip.locked||!trip.start||!trip.end)return trip;
    const updated=calculate(trip.start,trip.end,trip,activities);
    if(!updated)return trip;
    const {settings,quantities}=updated;
    if(!settings.enabled||quantities.paymentError||settings.tiers.some(t=>t.deductionBasis==='choose'))return trip;
    return recordFor({...trip,existing:trip},updated);
  }

  // Reading an existing trip never stamps or writes it. Only its inputs are
  // used. Its membership and all economic fields come from the same result.
  function projectTrip(trip,cfg=currentSettings()){
    if(!trip)return null;
    const row=normalizeStoredTrip(trip);
    const result=calculate(row.start,row.end,row,null,cfg);
    // An incomplete date range must remain accessible for correction.
    if(!result)return {...row,trip:null,duty:null,layover:null,allowance:null,
      quantities:null,payrollAmount:null,tierResults:[],activities:[]};
    const {quantities:q,payrollAmount:money,activities}=result;
    return {
      ...row,...layoverResultFields(q,money.amount,money.currency),...layoverPayment(q),
      includedEntryIds:q.included.map(entry=>entry.id),quantities:q,payrollAmount:money,activities
    };
  }

  function projectTrips(trips){
    const cfg=currentSettings();
    return (trips??listSaved()).map(trip=>projectTrip(trip,cfg)).filter(Boolean);
  }

  function listSaved(){
    const trips = typeof readTrips === 'function' ? readTrips() : [];
    return (trips || []).filter(Boolean).map(normalizeStoredTrip).sort((a, b) => String(b.start).localeCompare(String(a.start)));
  }

  function mainCards(nameOf){
    const cfg = currentSettings();
    return projectTrips().map(trip => mainLayoverCard(trip, {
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
    details(trip,name){
      const cfg=currentSettings();
      const result=projectTrip(trip,cfg);
      return result&&detailsLayoverView(result,{name,currency:cfg.currency});
    },
    included: (entries, quantities) => includedEntriesView(entries, quantities),
    pdfRows: trips=>pdfLayoverRows(projectTrips(trips),{currency:currentSettings().currency}),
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
    calculateSavedTripProjection:trip=>projectTrip(trip),
    calculateSavedTripProjections:projectTrips
  };
}
