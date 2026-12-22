// Entry dates are UTC activity dates. Resolve clocks before comparing duties.
export function zuluDate(date,time){
  if(!date||!time)return null;
  const value=new Date(`${date}T${time}:00Z`);
  return Number.isFinite(+value)?value:null;
}
export function dateAtOrAfter(date,time,reference=null){
  const value=zuluDate(date,time);
  if(value&&reference&&value<reference)value.setUTCDate(value.getUTCDate()+1);
  return value;
}
export function dutyActivityStart(row){
  return zuluDate(row.date,row.out||row.schedOut||row.std||row.dutyActivityReport||row.onDuty);
}
export function activityFinish(row,time=row.in||row.schedIn||row.sta||row.dutyActivityEnd||row.offDuty){
  const start=dutyActivityStart(row);
  return dateAtOrAfter(row.date,time,start)||start;
}
export function controlledDutyMinutes(control){
  return control?.state==='CLOSED'?Math.max(0,Math.round((Date.parse(control.end)-Date.parse(control.start))/60000)):0;
}

export function reportDate(date,clock,departure){
  const report=zuluDate(date,clock);
  if(report&&departure&&report>departure)report.setUTCDate(report.getUTCDate()-1);
  return report;
}
export function groupDutyEnd(group){
  if(!group)return null;
  const last=group.items?.at(-1)||group;
  if(last.dutyControl?.state==='CLOSED')return Date.parse(last.dutyControl.end);
  const date=last.date||group.date;
  return dateAtOrAfter(date,group.end,zuluDate(date,last.out||last.std||last.schedOut||group.start))?.getTime()??null;
}
export function briefingDutyMinutes(groups){
  const seen=new Set();
  let total=null;
  for(const group of groups){
    const entries=group.items?.length?group.items:[group];
    const first=entries[0],control=first.dutyControl;
    if(control){
      const id=control.id||first.dutyRootId||first.id;
      if(seen.has(id)||control.state!=='CLOSED')continue;
      seen.add(id);
      total+=controlledDutyMinutes(control);
      continue;
    }
    const stored=entries.map(e=>{
      if(Number.isFinite(e.totalDuty))return e.totalDuty;
      const match=/^(\d+):(\d{2})$/.exec(e.totalDuty);
      return match?Number(match[1])*60+Number(match[2]):null;
    });
    if(group.status==='done'&&stored.every(n=>n!=null)){
      total+=stored.reduce((a,b)=>a+b,0);
      continue;
    }
    const start=group.briefingStart??zuluDate(group.date,group.start)?.getTime(),end=groupDutyEnd(group);
    if(start!=null&&end!=null&&end>=start)total+=Math.round((end-start)/60000);
  }
  return total;
}

// The original ON remains untouched if locked. Its closing entry carries the
// same control ID and the complete membership. Resolve that pair once per Core snapshot.
export function indexDuties(records){
  const roots=new Map(),members=new Map(),closures=[];
  for(const row of records){
    if(row.recordKind!=='activity'||!row.dutyControl)continue;
    const control=row.dutyControl;
    if(control.startEntryId&&control.startEntryId!==row.id)closures.push(row);
    else roots.set(row.id,row);
  }
  for(const row of closures){
    const c=row.dutyControl,root=roots.get(c.startEntryId);
    if(root&&(root.dutyControl.id===c.id||(!root.dutyControl.id&&root.dutyControl.start===c.start))&&(c.endEntryId||c.memberIds?.at(-1))===row.id)
      roots.set(root.id,{...root,dutyControl:c});
  }
  for(const root of roots.values()){
    for(const id of root.dutyControl.memberIds||[])members.set(id,root);
    members.set(root.id,root);
  }
  return {roots,members};
}

// Reconcile the activity sequence when clocks, dates or membership change.
// A manually selected boundary remains fixed. Only automatic boundaries move.
export function reconcileDutyEdits(records,prior,{
  eligible,project,detach,provisional,beforeMinutes,checkoutMinutes
}){
  const keys=['date','dutyType','out','in','schedOut','schedIn','dutyActivityReport','dutyActivityEnd','rosterHidden'];
  const changed=new Set(),byId=new Map();
  for(const row of records){
    byId.set(row.id,row);
    const old=prior.get(row.id);
    if(!old||old!==row&&((old.activityStatus==='DRAFT')!==(row.activityStatus==='DRAFT')||
      keys.some(k=>(row[k]??'')!==(old[k]??''))))changed.add(row.id);
  }
  for(const id of prior.keys())if(!byId.has(id))changed.add(id);
  if(!changed.size)return records;
  const index=indexDuties(records);
  const valid=r=>r&&!r.rosterHidden&&eligible(r);
  const time=r=>+(dutyActivityStart(r)||zuluDate(r.date,'00:00'));
  const edits=new Map();
  const release=row=>{
    if(!row||row.locked||edits.has(row.id))return;
    edits.set(row.id,detach(row));
  };
  for(const id of changed){
    const old=prior.get(id);
    if(old?.dutyControl&&!old.dutyControl.startEntryId&&!valid(byId.get(id))){
      for(const member of old.dutyControl.memberIds||[id])release(byId.get(member));
    }
  }
  for(const root of index.roots.values()){
    if(!valid(root))continue;
    const old=root.dutyControl;
    const ids=new Set([root.id,...(old.memberIds||[])]);
    const lastId=old.endEntryId||old.memberIds?.at(-1)||root.id;
    const last=byId.get(lastId);
    const from=time(root),to=last?time(last):0;
    const inside=r=>valid(r)&&from&&to&&time(r)>=from&&time(r)<=to;
    const affected=[...changed].some(id=>ids.has(id)||old.state==='CLOSED'&&inside(byId.get(id)));
    if(!affected)continue;
    const eligibleMember=r=>{
      if(!valid(r))return false;
      if(r.id===root.id)return true;
      if(r.id===lastId)return true;
      if(old.state!=='CLOSED'||!valid(last))return ids.has(r.id);
      if(r.locked)return ids.has(r.id);
      if(!ids.has(r.id)&&(r.activityStatus==='DRAFT'||index.members.has(r.id)||r.dutyRootId||
          r.dutyControl||r.onDuty&&r.offDuty&&Number(r.totalDuty)>0))return false;
      return inside(r);
    };
    const members=records.filter(eligibleMember).sort((a,b)=>time(a)-time(b));
    if(!members.length)continue;
    let control={...old};
    const priorRoot=prior.get(root.id);
    if(!root.locked&&changed.has(root.id)&&old.startBasis==='settings'){
      const departure=zuluDate(root.date,root.schedOut||root.out);
      if(departure)control.start=new Date(+departure-beforeMinutes(root.dutyType)*60000).toISOString();
    }else if(!root.locked&&old.startBasis==='entry'&&priorRoot&&
      (root.date!==priorRoot.date||root.dutyActivityReport!==priorRoot.dutyActivityReport)){
      const start=reportDate(root.date,root.dutyActivityReport||root.onDuty,dutyActivityStart(root));
      if(start)control.start=start.toISOString();
    }
    if(old.provisional)control=provisional(root,members,control);
    else if(old.state==='CLOSED'){
      if(!valid(last)){
        control={...control,state:'OPEN',end:'',endEntryId:'',endBasis:''};
      }else if(changed.has(last.id)&&['actual','scheduled'].includes(old.endBasis)){
        const finish=last.in||last.schedIn||last.dutyActivityEnd;
        const base=dateAtOrAfter(last.date,finish,dutyActivityStart(last)||new Date(control.start));
        const end=base&&new Date(+base+(last.in||last.schedIn?checkoutMinutes(last.dutyType):0)*60000);
        if(end&&+end>=Date.parse(control.start)){
          control.end=end.toISOString();
          control.endBasis=last.in?'actual':'scheduled';
        }else control={...control,state:'OPEN',end:'',endEntryId:'',endBasis:''};
      }
    }
    if(control.state==='CLOSED'&&Date.parse(control.end)<Date.parse(control.start))continue;
    const closingId=control.endEntryId||lastId;
    if(control.state==='CLOSED'&&byId.get(closingId)?.locked)continue;
    if(root.locked&&!control.startEntryId)continue;
    control.memberIds=members.map(r=>r.id);
    control.totalDutyAtLast=true;
    control.minutes=controlledDutyMinutes(control);
    for(const id of ids)if(!control.memberIds.includes(id))release(byId.get(id));
    for(const member of members){
      if(member.locked)continue;
      const updated=project(member,root,control);
      edits.set(member.id,updated);
    }
  }
  return edits.size?records.map(row=>edits.get(row.id)||row):records;
}

export function createDutySessions({controlledDuty,dutyEligible=()=>true,requiresManualDutyControl,isFlight,shiftTime,hhmm,maxReasonableDutyMin=18*60,reportBeforeMins=()=>0,checkoutAfterMins=()=>0}){
  function flightDutyWindow(f){
    if(!f||!f.date||!dutyEligible(f))return null;
    const explicit=controlledDuty(f);if(explicit){if(explicit.control.state!=='CLOSED')return null;const report=new Date(explicit.control.start),release=new Date(explicit.control.end);if(!Number.isFinite(+report)||!Number.isFinite(+release)||release<report)return null;return {entry:f,report,release,activityStart:report,activityEnd:release,rootId:explicit.root.id,control:explicit.control}}

    if(requiresManualDutyControl(f))return null;
    const before=Number(reportBeforeMins(f.dutyType))||0,after=Number(checkoutAfterMins(f.dutyType))||0;
    const reportTime=f.onDuty||(f.schedOut?shiftTime(f.schedOut,-before):''),releaseTime=f.offDuty||(f.schedIn?shiftTime(f.schedIn,after):'');
    if(!reportTime||!releaseTime)return null;
    const departure=dutyActivityStart(f),report=reportDate(f.date,reportTime,departure);
    if(!report)return null;
    const release=dateAtOrAfter(f.date,releaseTime,departure||report);
    if(!release)return null;
    if(isFlight(f)&&(!f.out||!f.in))return null;
    const activityStart=departure||report,activityEnd=f.in||f.schedIn?activityFinish(f):release;
    const own=Math.round((release-report)/60000);
    if(own<=0||own>maxReasonableDutyMin){console.warn('Ignoring unreasonable non-flight duty window',f.id,f.date,own);return null}
    return{entry:f,activityStart,activityEnd,report,release};
  }
  function buildDutySessions(fs){
    const windows=(fs||[]).map(flightDutyWindow).filter(Boolean).sort((a,b)=>a.activityStart-b.activityStart);
    const groups=[],explicit=new Map();let cur=null;
    const push=()=>{if(cur)groups.push(cur);cur=null};
    for(const w of windows){
      if(w.control){
        push();
        if(!explicit.has(w.rootId)){
          const group={...w,windows:[]};
          explicit.set(w.rootId,group);
          groups.push(group);
        }
        explicit.get(w.rootId).windows.push(w);
        continue;
      }
      if(!cur){cur={windows:[w],report:w.report,release:w.release,activityEnd:w.activityEnd};continue}
      const gap=Math.round((w.activityStart-cur.activityEnd)/60000);
      const proposedRelease=new Date(Math.max(cur.release.getTime(),w.release.getTime()));
      const proposedMinutes=Math.round((proposedRelease-cur.report)/60000);
      const sameDuty=gap>=-120&&gap<=300&&proposedMinutes>0&&proposedMinutes<=maxReasonableDutyMin;
      if(sameDuty){cur.windows.push(w);cur.release=proposedRelease;if(w.activityEnd>cur.activityEnd)cur.activityEnd=w.activityEnd}
      else{push();cur={windows:[w],report:w.report,release:w.release,activityEnd:w.activityEnd}}
    }
    push();
    return groups.map((g,i)=>{
      const entries=g.windows.map(x=>x.entry),flights=entries.filter(isFlight),minutes=g.control?controlledDutyMinutes(g.control):Math.round((g.release-g.report)/60000);
      return{id:g.control?.id||`duty-${g.report.toISOString()}-${i}`,reportDate:g.report.toISOString().slice(0,10),report:hhmm(g.report),endDate:g.release.toISOString().slice(0,10),end:hhmm(g.release),startDateTime:g.report,endDateTime:g.release,minutes,sectors:flights.length,entries,firstFlight:flights[0]||null,dep:flights[0]?.dep||entries[0]?.dep||'',arr:flights.at(-1)?.arr||entries.at(-1)?.arr||''};
    });
  }
  return {flightDutyWindow,buildDutySessions};
}
