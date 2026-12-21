import {layoverPayment} from './layover-settings.mjs';
/**
 * Read-only view models (§01 Main, §03 Details, §04 Included, §06 PDF).
 * Screens read the stored layover fields.
 */

import {layoverBreakdown, formatDurationText, formatPayableText} from './layover-quantities.mjs';
import {normalizeStoredTrip} from './universal-payroll.mjs';

function monthYearFromStart(start){
  const d = new Date(String(start || '').includes('T') && !/[Z+-]\d{2}:?\d{2}$/.test(start) ? `${start}Z` : start);
  if(!Number.isFinite(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', {month: 'long', year: 'numeric'});
}

function moneyText(amount, currency){
  if(amount == null || amount === '' || !Number.isFinite(Number(amount))) return '';
  const n = Number(amount);
  if(!n) return '';
  return `${n.toFixed(2)} ${String(currency || '').toUpperCase()}`.trim();
}

function positiveNumber(value){
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Display reads the stored minutes and the stored amount. */
export function resolveLayoverDisplay(trip = {}, opts = {}){
  const row = normalizeStoredTrip(trip) || {};
  const payableMins = positiveNumber(row.layover);
  const durationMins = positiveNumber(row.trip);
  const notReceived = !!row.notReceived;
  const currency = String(row.allowanceCurrency || opts.currency || '').toUpperCase();
  const payment=layoverPayment(row);
  const amountValue = payment.paidOutsidePayslip ? 0 : positiveNumber(row.allowance);
  const cashText = payment.cashAmount > 0
    ? moneyText(row.cashAmount, row.cashCurrency)
    : '';
  return {
    payableMins,
    payableText: row.tierResults?.length ? row.tierResults.map(t=>t.text).join(" + ") : row.payableUnit && row.payableQuantity!=null ? formatPayableText({...row,totalPayableMinutes:payableMins}) : formatDurationText(payableMins),
    durationMins,
    durationText: formatDurationText(durationMins),
    amountValue,
    amountText: moneyText(amountValue, currency),
    currency,
    cashText,
    notReceived,
    amountFrozen: false
  };
}

/** §01 Main card row */
export function mainLayoverCard(trip, opts = {}){
  const row = normalizeStoredTrip(trip) || {};
  const name = opts.name || row.name || 'LAYOVER';
  const display = resolveLayoverDisplay(row, opts);
  return {
    id: row.id,
    name,
    monthYear: monthYearFromStart(row.start),
    start: row.start,
    end: row.end,
    totalPayableTime: display.payableText,
    amount: display.amountText,
    cash: display.cashText,
    payableMins: display.payableMins,
    amountValue: display.amountValue,
    amountFrozen: false,
    readOnly: false
  };
}

// Use the saved deduction only. Older trips can have minutes without a basis.
function savedDeduction(minutes,label){
  if(!positiveNumber(minutes))return null;
  return {label:label||'Deduction',text:'−'+formatDurationText(minutes)};
}

/** §03 Details */
export function detailsLayoverView(trip, opts = {}){
  const row = normalizeStoredTrip(trip) || {};
  const display = resolveLayoverDisplay(row, opts);
  const saved=row.savedQuantities;
  const basis=saved?.deduct;
  const sum=basis?.duty?saved.dutySumMinutes:basis?.flight?saved.flightSumMinutes:null;
  const deduction=row.tierResults?.length||(row.payableUnit&&row.payableUnit!=='hours')
    ?null:savedDeduction(sum??saved?.deductedMinutes??row.duty,basis?.label||(basis?.duty?'Total Duty':''));
  return {
    id: row.id,
    name: opts.name || row.name || 'LAYOVER',
    start: row.start,
    end: row.end,
    totalDuration: display.durationText,
    deduction,
    tiers:(row.tierResults||[]).map(t=>({...t,savedDeduction:savedDeduction(t.minutes,t.deduction)})),
    totalPayableTime: display.payableText,
    amount: display.amountText,
    cashReceived: display.cashText,
    remarks: row.remarks || '',
    amountFrozen: false,
    readOnly: false,
    canEdit: true,
    canDelete: true
  };
}

/** §04 Included Entries — format only positive shares supplied by the Core. */
export function includedEntriesView(entries = [], quantities = null, deduct = null){
  const rows=quantities?layoverBreakdown({
    savedQuantities:{...quantities,deduct:quantities.deduct??deduct},
    duty:quantities.deductedMinutes,payableUnit:quantities.payableUnit,tierResults:quantities.tierResults
  },entries,{},{}).entries:entries;
  return rows.map(entry=>({
    id:entry.id,date:entry.date||'',dutyType:entry.dutyType||'',
    from:entry.dep||'',to:entry.arr||'',
    deductions:(entry.shares||[]).map(d=>savedDeduction(d.minutes,d.label)).filter(Boolean),
    amount:'',cashReceived:''
  }));
}

/** §06 PDF Layover columns + Out of Payroll */
export function pdfLayoverRows(trips = [], opts = {}){
  return (trips || []).map(source => {
    const trip = normalizeStoredTrip(source) || {};
    const display = resolveLayoverDisplay(trip, opts);
    const amount=display.amountText;
    const outOfPayroll=display.cashText;
    return {
      name: trip.name || 'Layover',
      startDate: String(trip.start || '').slice(0, 10),
      totalTime: display.payableText,
      amount,
      outOfPayroll
    };
  });
}

/** Live Add Layover projection panel (quantities + payroll stub amount). */
export function addLayoverProjectionView(quantities, payrollAmount, opts = {}){
  if(!quantities){
    return {empty: true, htmlHint: 'Enter Layover start and Layover end.'};
  }
  const rows = [
    {label: 'Total Duration', value: formatDurationText(quantities.totalDurationMinutes), money: ''}
  ];
  if(quantities.tierResults){
    quantities.tierResults.forEach((t,i)=>rows.push({label:'Tier '+(i+1)+(t.deduction?' − '+t.deduction+' '+formatDurationText(t.minutes):''),value:t.text,money:moneyText(t.amount,payrollAmount.currency)}));
  }else{
  const deduct = quantities.deduct || {};
  if(deduct.duty) rows.push({label: 'Total Duty Sum', value: formatDurationText(quantities.dutySumMinutes), money: ''});
  if(deduct.flight) rows.push({label: deduct.label, value: formatDurationText(quantities.flightSumMinutes), money: ''});
  rows.push({label: 'Total Payable Time', value: formatPayableText(quantities), money: ''});
  }
  const amount = payrollAmount?.amount != null && Number(payrollAmount.amount) > 0
    ? moneyText(payrollAmount.amount, payrollAmount.currency || opts.currency)
    : '';
  if(amount && !quantities.notReceived){
    rows.push({label: 'Calculated Amount', value: '', money: amount});
  }
  if(quantities.paidInCash){
    rows.push({label: 'Paid in Cash', value: 'On', money: payrollAmount?.outOfPayrollAmount ? moneyText(payrollAmount.outOfPayrollAmount, payrollAmount.outOfPayrollCurrency || opts.currency) : ''});
  }
  return {
    empty: false,
    rows,
    warnings: quantities.warnings || []
  };
}
