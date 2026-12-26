import {
  bindContributions,creditHoursSettingsFrom,creditIsManual,nightSettings,primaryMinutes,readableStoredCredit
} from './activity-credit-assign.mjs';
import {defaultUniversalConfig,normalizeConfig} from './universal-payroll.mjs';
import {nightAtAirport} from './night-route.mjs';
/**
 * Credit read for month sums: manual stored credit, else stored readable credit,
 * else the same minutes the open Entry shows. Assignment stays in activity-credit-assign.mjs.
 */

const CREDIT_POLICY_KINDS=Object.freeze({
  MAC_IBC:'mac-ibc',
  UNIVERSAL_NEUTRAL:'universal-neutral'
});

const DEFAULT_MOROCCO_IATA=Object.freeze([
  'CMN','RAK','FEZ','TNG','RBA','OUD','AGA','NDR','ESU','OZZ','ERH','EUN','TTU','UAR','BEM'
]);

export function createActivityCreditPolicy({
  upper,getAirportIndex,isPositioning,numericTime,appSettings,paySettings,zuluDate
}={},options={}){
  const kind=options.kind===CREDIT_POLICY_KINDS.UNIVERSAL_NEUTRAL
    ?CREDIT_POLICY_KINDS.UNIVERSAL_NEUTRAL
    :CREDIT_POLICY_KINDS.MAC_IBC;
  const MOROCCO_IATA=new Set(options.moroccoIata||DEFAULT_MOROCCO_IATA);
  let previewing=false;

  function isMoroccoCode(code){
    code=upper(code);
    if(MOROCCO_IATA.has(code))return true;
    const airport=getAirportIndex()?.[code];
    return !!(airport&&(upper(airport.country)==='MA'||airport.tz==='Africa/Casablanca'||upper(airport.icao||'').startsWith('GM')));
  }

  function clockMinute(value){
    const match=String(value??'').trim().match(/^(\d{1,2}):(\d{2})$/);
    if(!match)return null;
    const hour=Number(match[1]),minute=Number(match[2]);
    if(!Number.isInteger(hour)||!Number.isInteger(minute)||hour>23||minute>59)return null;
    return hour*60+minute;
  }

  function spanMins(start,end){
    const from=clockMinute(start),to=clockMinute(end);
    if(from==null||to==null)return 0;
    let delta=to-from;
    if(delta<=0)delta+=1440;
    return delta;
  }

  function airportLookup(code){
    return getAirportIndex()?.[upper(code)];
  }

  function endInstant(date,start,end){
    const begin=zuluDate?.(date,start);
    if(!begin||!end)return begin||null;
    const finish=zuluDate(date,end);
    if(!finish)return begin;
    return finish<=begin?new Date(finish.getTime()+86400000):finish;
  }

  function nightEndpoint(row,arrival){
    if(!row?.date||!row?.out||(arrival&&!row.in))return false;
    const instant=arrival?endInstant(row.date,row.out,row.in):zuluDate?.(row.date,row.out);
    return nightAtAirport(instant,airportLookup(arrival?row.arr:row.dep));
  }

  function entryPayConfig(){
    const raw=paySettings?.()?.universal;
    const cfg=normalizeConfig(raw||defaultUniversalConfig());
    const credit=creditHoursSettingsFrom(appSettings?.()?.creditHours);
    const rule=cfg.variable.time.flightRule??credit.flight;
    cfg.variable.time.flightRule={...rule,basis:({scheduledTime:'scheduledBlock',blockTime:'actualBlock'})[rule.basis]||rule.basis,
      direction:rule.direction||'up',minutes:rule.minutes||30};
    if(!raw?.variable?.posTime){
      const old=credit.positioning;
      if(['scheduledBlock','actualBlock','airTime','fixed'].includes(old.basis)){
        Object.assign(cfg.variable.posTime,{enabled:cfg.paymentTiers.enabled,target:'flight',
          basis:old.basis,fixed:old.fixed||'',rounding:!!old.rounding,direction:old.direction||'up',minutes:old.minutes||30});
      }
      if(cfg.variable.distance.enabled)Object.assign(cfg.variable.posDistance,{enabled:true,target:'flight'});
    }
    cfg.nightPay=nightSettings(raw?.nightPay,credit.companyNight);
    return cfg;
  }

  function entryPreviewCreditMins(entry){
    if(!entry||entry.locked||previewing)return null;
    previewing=true;
    try{
      const settings=creditHoursSettingsFrom(appSettings?.()?.creditHours);
      const pay=entryPayConfig();
      const preview=bindContributions({...entry},entry,settings,{
        pay,
        airportLookup,
        nightEndpoint,
        flightBasis:pay.variable.time.flightRule?.basis||settings.flight.basis,
        resolveNm:()=>null,
        zone:code=>airportLookup(code)?.tz,
        timeSpanMins:spanMins,
        canonicalDutyType:type=>type||'Flight',
        groundSubtype:row=>row?.groundDutyType||'',
        airportCountry:code=>airportLookup(code)?.country||'',
        homeBase:'',
        flights:options.flights,
        preview:true
      });
      const minutes=readableStoredCredit(preview);
      return minutes!=null?minutes:primaryMinutes(preview);
    }catch{
      return null;
    }finally{
      previewing=false;
    }
  }

  function creditMinsForEntry(entry){
    if(!entry)return null;
    if(creditIsManual(entry)){
      const manual=readableStoredCredit(entry);
      if(manual!=null)return manual;
      if(Object.prototype.hasOwnProperty.call(entry,'credit'))return numericTime(entry.credit);
      return null;
    }
    const stored=readableStoredCredit(entry);
    if(stored!=null)return stored;
    const preview=entryPreviewCreditMins(entry);
    if(preview!=null)return preview;
    if(entry.payContributions||entry.nightDutyCredit?.minutes)return primaryMinutes(entry);
    if(!Object.prototype.hasOwnProperty.call(entry,'credit'))return null;
    return numericTime(entry.credit);
  }

  /** Pay-only: Morocco departure to a non-Morocco arrival. Operational Positioning is unchanged. */
  function positioningCashEligible(entries){
    return (entries||[]).some(entry=>isPositioning(entry)&&isMoroccoCode(entry.dep)&&entry.arr&&!isMoroccoCode(entry.arr));
  }

  return {kind,isMoroccoCode,creditMinsForEntry,positioningCashEligible};
}
