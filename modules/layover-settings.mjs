/**
 * Layover Allowance settings (§05 articulation).
 * Times/units only live in Layover; rates/currency are Settings inputs for Payroll.
 */

const modes={hours:'layoverHours',days:'tripDays',nights:'nights'};
const labels={schedBlock:'Schedule Block',block:'Actual Block',airTime:'Air Time',totalDuty:'Total Duty'};

function number(value){
  return value==null || value==='' || !Number.isFinite(Number(value)) ? null : Number(value);
}
export function emptyLayoverSettings(){return normalizeLayoverSettings({})}

export function normalizeLayoverSettings(raw,opts={}){
  const base=singleSettings(raw,opts);
  const rows=Array.isArray(raw?.tiers)?raw.tiers.slice(0,3):base.enabled?[base]:[];
  const tiers=rows.map(row=>{
    const {paidBy,rate,taxPct,dayBasis,deductionBasis}=singleSettings(row,opts);
    return {paidBy,rate,taxPct,dayBasis,deductionBasis};
  });
  return {...singleSettings({...base,...tiers[0],enabled:!!tiers.length},opts),tiers};
}

function singleSettings(raw,opts){
  const lay=raw||{}, c=lay.components;
  const enabled=lay.enabled===true;
  const paidBy=c ? (c.nights?.enabled?'nights':c.tripDays?.enabled?'days':'hours')
    : Object.hasOwn(modes,lay.paidBy)?lay.paidBy:'hours';
  const box=c?.[modes[paidBy]]||lay;
  const d=lay.deductions||lay.deduct||{};
  let basis=lay.deductionBasis;
  if(basis==null){
    const old=[(d.flightTime||d.flight)&&'block',(d.dutyTime||d.duty)&&'totalDuty',
      (d.credit||d.positioning||d.otherActivities)&&'choose'].filter(Boolean);
    basis=old.length>1?'choose':old[0]||'';
  }
  if(basis && !Object.hasOwn(labels,basis))basis='choose';
  const active=enabled && paidBy==='hours' && basis!=='choose'?basis:'';
  const allowance=x=>({enabled:x?.enabled===true,amount:number(x?.amount??x?.rate),taxPct:x?.taxPct??''});
  return {enabled,paidBy,dayBasis:(c?.tripDays?.basis??lay.dayBasis)==='hours24'?'hours24':'calendar',
    rate:number(box.rate),taxPct:box.taxPct??'',currency:String(opts.currency||lay.currency||''),
    deductionBasis:basis,deduct:{flight:!!active&&active!=='totalDuty',duty:active==='totalDuty',label:labels[active]||''},
    offAllowance:allowance(c?.offDaysAway??lay.offAllowance),holidayAllowance:allowance(lay.holidayAllowance),
    enablePaidInCash:lay.enablePaidInCash===true,enableNotReceived:lay.enableNotReceived===true};
}

/** Which Add Layover controls are visible for the current settings. */
export function layoverFormVisibility(settings){
  const s = normalizeLayoverSettings(settings);
  return {
    showHoursFields: s.enabled && s.paidBy === 'hours',
    showDaysFields: s.enabled && s.paidBy === 'days',
    showNightsFields: s.enabled && s.paidBy === 'nights',
    showDeductHints: s.enabled && s.paidBy === 'hours' && (s.deduct.flight || s.deduct.duty),
    showNotReceived: s.enableNotReceived === true,
    showPaidInCash: s.enablePaidInCash === true,
    showHoliday: s.holidayAllowance.enabled === true,
    showOff: s.offAllowance.enabled === true,
    allowanceEnabled: s.enabled === true
  };
}

/** Write LEGO settings back onto payroll config.layover without renaming persisted keys. */
export function applyLayoverSettingsToPayrollConfig(config, settings){
  const s = normalizeLayoverSettings(settings, {currency: config?.currency});
  const next = {...(config || {})};
  const lay = {...(next.layover || {})};
  lay.enabled = s.enabled;
  lay.tiers=s.tiers;
  lay.enablePaidInCash = s.enablePaidInCash;
  lay.enableNotReceived = s.enableNotReceived;
  lay.deductionBasis=s.deductionBasis;
  delete lay.deductions;
  delete lay.utcOffsetHours;
  delete lay.utcOffset;
  lay.holidayAllowance=s.holidayAllowance;
  const components={};
  for(const [mode,key] of Object.entries(modes)){
    const selected=mode===s.paidBy;
    components[key]={...lay.components?.[key],enabled:s.enabled&&selected};
    if(selected)Object.assign(components[key],{rate:s.rate??'',taxPct:s.taxPct});
  }
  components.tripDays.basis=s.dayBasis;
  components.offDaysAway={enabled:s.offAllowance.enabled,rate:s.offAllowance.amount,taxPct:s.offAllowance.taxPct};
  lay.components=components;
  next.layover=lay;
  return next;
}
