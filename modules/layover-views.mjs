import {layoverPayment} from './layover-settings.mjs';
/**
 * Read-only view models (§01 Main, §03 Details, §04 Included, §06 PDF).
 * Screens format the Core projection.
 */

import {formatDurationText, formatPayableText} from './layover-quantities.mjs';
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

/** Formatting only. */
export function resolveLayoverDisplay(trip = {}, opts = {}){
  const row = normalizeStoredTrip(trip) || {};
  const q=row.quantities;
  const payableMins=positiveNumber(q?.totalPayableMinutes);
  const durationMins=positiveNumber(q?.totalDurationMinutes);
  const notReceived = !!row.notReceived;
  const currency = String(row.allowanceCurrency || opts.currency || '').toUpperCase();
  const payment=layoverPayment(row);
  const amountValue = payment.paidOutsidePayslip ? 0 : positiveNumber(row.payrollAmount?.amount);
  const cashText = payment.cashAmount > 0
    ? moneyText(row.cashAmount, row.cashCurrency)
    : '';
  return {
    payableMins,
    payableText:q?.quantityText||'',
    durationMins,
    durationText:q?formatDurationText(durationMins):'',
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

function deductionText(minutes){
  return positiveNumber(minutes)?'−'+formatDurationText(minutes):'';
}

/** §03 Details */
export function detailsLayoverView(trip, opts = {}){
  const row=normalizeStoredTrip(trip)||{};
  const display=resolveLayoverDisplay(row,opts);
  const q=row.quantities;
  const tiers=q?.tierResults||[];
  return {
    id:row.id,name:opts.name||row.name||'LAYOVER',start:row.start,end:row.end,
    totalDuration:display.durationText,
    deduction:tiers.length||q?.payableUnit!=='hours'?'':deductionText(q.deductedMinutes),
    tiers:tiers.map(t=>({...t,deductionText:deductionText(t.minutes)})),
    totalPayableTime:display.payableText,amount:display.amountText,cashReceived:display.cashText,
    entries:includedEntriesView(q?.included||[],q),
    warnings:q?.warnings||[],
    remarks:row.remarks||'',amountFrozen:false,readOnly:false,canEdit:true,canDelete:true
  };
}

/** §04 Each positive duration is formatted in tier order. No second allocation. */
export function includedEntriesView(entries = [], quantities = null){
  const tiers=quantities?.tierResults;
  const rows=entries.map(entry=>({id:entry.id,date:entry.date||'',dutyType:entry.dutyType||'',
    from:entry.dep||'',to:entry.arr||'',deductions:[],amount:'',cashReceived:''}));
  if(!tiers?.length){
    entries.forEach((entry,i)=>{
      const text=deductionText(entry.deducted);
      if(text)rows[i].deductions.push(text);
    });
  }else{
    const byId=new Map(rows.map(row=>[row.id,row]));
    for(const tier of tiers){
      for(const part of tier.included||[]){
        const text=deductionText(part.deducted);
        if(text)byId.get(part.id)?.deductions.push(text);
      }
    }
  }
  return rows;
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
    if(quantities.deductedMinutes>0)rows.push({label:'Deduction',value:deductionText(quantities.deductedMinutes),money:''});
    rows.push({label:'Total Payable Time',value:formatPayableText(quantities),money:''});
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
