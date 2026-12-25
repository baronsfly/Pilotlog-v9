// Single public write entry. Internal writers stay unreachable from other modules.
import {createCoreActivityWriter} from './core-records.mjs';
import {createDatabaseValues} from './operational-persist.mjs';

export function createWriteCore({
  coreRecords,recordRevision,getDatabase,ensureDatabase,recordsReplacing,
  touchDatabase,flushDatabase,refreshDuty,notifyDutyChange,refreshLayovers,
  readTrips,storeTrips,restoreTrips,notifyTripChange,
  businessKeys,arrayKeys,collectionKeys,touchOperationalDatabase,scheduleFlightPersist,
  receiveRemote,mergeLedgers,copyJson,ledgerKey,skipSeedKeys,
  replaceDatabase,installDatabase,recoverDatabase
}){
  const values=createDatabaseValues({
    getDatabase,ensureDatabase,businessKeys,arrayKeys,collectionKeys,touchOperationalDatabase
  });
  const activities=createCoreActivityWriter({
    coreRecords,recordRevision,getDatabase,ensureDatabase,recordsReplacing,
    touchDatabase,flushDatabase,refreshDuty,notifyDutyChange,refreshLayovers,
    readTrips,storeTrips,restoreTrips,notifyTripChange
  });
  const {databaseValue,load,loadObject}=values;
  const {commitCoreActivities,replaceActivitySelection,upsertCoreActivity,removeCoreActivities,
    persistCoreActivities,replaceEntryActivitiesDurable}=activities;
  const {setLocalJson,saveObject,removeBusinessValue}=values;

  function putLocalForm(id,form){
    const db=ensureDatabase();
    const forms=db.localForms??={};
    forms[id]=form;
    scheduleFlightPersist();
    return form;
  }
  function deleteLocalForm(id){
    const db=getDatabase();
    if(db?.localForms)delete db.localForms[id];
  }
  function receiveSync(db,key,value){
    return receiveRemote(db,key,value);
  }
  function receiveDrafts(db,rows){
    const ids=new Set((db.records||[]).map(row=>row.id));
    for(const row of rows||[]){
      if(row?.activityStatus==='DRAFT'&&!ids.has(row.id)){
        db.records.push(row);
        ids.add(row.id);
      }
    }
  }
  function receiveLedger(db,history){
    if(!Array.isArray(history))return;
    db.values[ledgerKey]=mergeLedgers(db.values[ledgerKey],history);
  }
  function seedMissingValues(db,remoteValues){
    for(const [key,value] of Object.entries(remoteValues||{})){
      if(db.values[key]===undefined&&!skipSeedKeys.includes(key))db.values[key]=copyJson(value);
    }
  }
  function writeReplica(db,replica,{clearPreSync=false}={}){
    if(clearPreSync)delete db.preSync162;
    db.replica162=replica;
    return db.replica162;
  }
  function writePreSync(db,value){
    db.preSync162=value;
    return db.preSync162;
  }

  function writeCore(request={}){
    const kind=request.kind;
    if(kind==='activities')return commitCoreActivities(request.value,request.options);
    if(kind==='activity')return upsertCoreActivity(request.value);
    if(kind==='activity-selection')return replaceActivitySelection(request.predicate,request.value);
    if(kind==='activity-remove')return removeCoreActivities(request.predicate,request.options);
    if(kind==='entry-activities')return replaceEntryActivitiesDurable(request.value);
    if(kind==='flush')return persistCoreActivities();
    if(kind==='values')return setLocalJson(request.key,request.value);
    if(kind==='values-object')return saveObject(request.key,request.value);
    if(kind==='values-remove')return removeBusinessValue(request.key);
    if(kind==='draft-put')return putLocalForm(request.id,request.value);
    if(kind==='draft-delete')return deleteLocalForm(request.id);
    if(kind==='sync-receive')return receiveSync(request.database,request.key,request.value);
    if(kind==='sync-drafts')return receiveDrafts(request.database,request.value);
    if(kind==='sync-ledger')return receiveLedger(request.database,request.value);
    if(kind==='sync-seed')return seedMissingValues(request.database,request.value);
    if(kind==='replica')return writeReplica(request.database,request.value,request.options);
    if(kind==='pre-sync')return writePreSync(request.database,request.value);
    if(kind==='replace')return replaceDatabase(request.value,request.options);
    if(kind==='install')return installDatabase(request.value);
    if(kind==='recover')return recoverDatabase(request.value);
    throw Error('Unknown write kind: '+kind);
  }

  return {writeCore,databaseValue,load,loadObject};
}
