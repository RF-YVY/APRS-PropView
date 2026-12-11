const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
function setup(){
 const layer=()=>({items:new Set(),addLayer(m){this.items.add(m)},removeLayer(m){this.items.delete(m)},hasLayer(m){return this.items.has(m)}});
 const ctx={window:{pvUI:{validPosition:()=>true,directPath:()=>true}},document:{getElementById:()=>null},console,Date,Set,Map,setTimeout,clearTimeout,L:{divIcon:x=>x,marker:(ll)=>({ll,ghost:false,bindPopup(p){this.popup=p;return this},setPopupContent(p){this.popup=p;return this},bindTooltip(){return this},addTo(l){l.addLayer(this);return this},on(){},closeTooltip(){},setLatLng(ll){this.ll=ll;return this},setIcon(){},getElement(){return {querySelector:()=>({classList:{add:()=>this.ghost=true,remove:()=>this.ghost=false}})}}})}};
 vm.createContext(ctx);
 for(const file of ['map','stations'])vm.runInContext(fs.readFileSync(`static/js/${file}.js`,'utf8'),ctx);
 const m=ctx.window.pvMap,s=ctx.window.pvStations;
 m.rfLayer=layer();m.isLayer=layer();m._escapeHtml=String;m._weatherRowsHTML=()=>'';m._refreshLinesUsingStation=()=>{};m._clearLineVisuals=()=>{};
 s._scheduleRenderStationList=()=>{};s._renderStationList=()=>{};s.render=()=>{};
 return {m,s};
}
test('RF and IS retain independent positions, filters, ghost clocks and expiry',()=>{
 const {m,s}=setup(),now=Date.now()/1000;
 const rf={callsign:'W5NEM',source:'rf',latitude:34.2565,longitude:-88.3917,last_heard:now-40*60,is_direct:true};
 const is={...rf,source:'aprs_is',latitude:35,last_heard:now-25*60};
 s.updateStation(rf);s.updateStation(is);
 assert.equal(Object.keys(m.rfMarkers).length,1);assert.equal(Object.keys(m.isMarkers).length,1);
 assert.equal(m.rfMarkers.W5NEM.ll[0],rf.latitude);
 assert.equal(m.stationMeta.W5NEM.last_heard,rf.last_heard);
 assert.match(m.rfMarkers.W5NEM.popup,/Via RF \/ Via IS/);
 m.ghostStaleMarkers(30);assert.equal(m.rfMarkers.W5NEM.ghost,true);assert.equal(m.isMarkers.W5NEM.ghost,false);
 m.showDirectRFOnly=true;m.applyAllTypeFilters();assert(m.rfLayer.hasLayer(m.rfMarkers.W5NEM));assert(!m.isLayer.hasLayer(m.isMarkers.W5NEM));
 s.syncStations([rf],[is]);assert(m.rfMarkers.W5NEM);assert.equal(m.stationMeta.W5NEM.last_heard,rf.last_heard);
 m.expireStaleStations(35);assert.equal(m.rfMarkers.W5NEM,undefined);assert(m.isMarkers.W5NEM);assert(s.isStations.W5NEM);
 assert.equal(m.stationMeta['aprs_is:W5NEM'].last_heard,is.last_heard);
 s.removeStation('W5NEM','rf');assert(s.isStations.W5NEM);
});
test('removing IS retains RF metadata and marker',()=>{
 const {m,s}=setup(),rf={callsign:'W5NEM',source:'rf',latitude:34,longitude:-88,last_heard:Date.now()/1000};
 s.updateStation(rf);s.updateStation({...rf,source:'aprs_is'});
 m.removeStation('W5NEM','aprs_is');assert(m.rfMarkers.W5NEM);assert(m.stationMeta.W5NEM);assert.equal(m.stationMeta['aprs_is:W5NEM'],undefined);
});
