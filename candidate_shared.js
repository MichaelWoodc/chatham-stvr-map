// Spatial filtering uses parcel polygons against the common area, not just parcel bounding boxes.
const candidateTileCache=new Map();
let propertySourcesPromise=null;
function getPropertySources(){
 if(!propertySourcesPromise)propertySourcesPromise=fetch('data/property_sources.json').then(r=>{if(!r.ok)throw Error('Property sources HTTP '+r.status);return r.json()}).catch(error=>{propertySourcesPromise=null;throw error});
 return propertySourcesPromise;
}
function realEstateSourceKey(raw){try{const url=new URL(raw),host=url.hostname.replace(/^www\./,''),match=host==='realtor.com'?url.pathname.match(/M(\d{5})-?(\d{5})/i):null;return match?'realtor:'+match[1]+match[2]:url.href}catch{return ''}}
function realEstateLinks(urls){
 const seen=new Set();return [...new Set(urls||[])].sort((a,b)=>b.length-a.length).map(raw=>{try{const url=new URL(raw);if(!['http:','https:'].includes(url.protocol))return '';const key=realEstateSourceKey(raw);if(seen.has(key))return '';seen.add(key);const host=url.hostname.replace(/^www\./,'');const label=host.includes('realtor.com')?'Realtor':host.includes('redfin.com')?'Redfin':host;return `<a href="${esc(url.href)}" target="_blank" rel="noopener">${esc(label)} ↗</a>`}catch{return ''}}).filter(Boolean).join(' · ');
}
async function fillPropertySources(root){
 try{const sources=await getPropertySources();for(const node of root.querySelectorAll('[data-property-source-pin]')){let excluded=[];try{excluded=JSON.parse(node.dataset.propertySourceExclude||'[]')}catch{}const keys=new Set(excluded.map(realEstateSourceKey)),urls=(sources[pin(node.dataset.propertySourcePin)]||[]).filter(x=>!keys.has(realEstateSourceKey(x)));node.innerHTML=realEstateLinks(urls)}}catch(error){console.warn('Property links unavailable',error)}
}
function pointInRing(point,ring){let inside=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[i],b=ring[j];if(((a[1]>point[1])!==(b[1]>point[1]))&&(point[0]<(b[0]-a[0])*(point[1]-a[1])/(b[1]-a[1])+a[0]))inside=!inside}return inside}
function pointOnSegment(p,a,b){return Math.abs(cross(a,b,p))<1e-12&&p[0]>=Math.min(a[0],b[0])-1e-10&&p[0]<=Math.max(a[0],b[0])+1e-10&&p[1]>=Math.min(a[1],b[1])-1e-10&&p[1]<=Math.max(a[1],b[1])+1e-10}
function pointOnRing(point,ring){return ring.some((a,i)=>pointOnSegment(point,a,ring[(i+1)%ring.length]))}
function pointInPolygon(point,polygon){return (pointInRing(point,polygon[0])||pointOnRing(point,polygon[0]))&&!polygon.slice(1).some(hole=>pointInRing(point,hole)&&!pointOnRing(point,hole))}
function segmentsIntersect(a,b,c,d){const ab1=cross(a,b,c),ab2=cross(a,b,d),cd1=cross(c,d,a),cd2=cross(c,d,b);return ((ab1>0&&ab2<0||ab1<0&&ab2>0)&&(cd1>0&&cd2<0||cd1<0&&cd2>0))||pointOnSegment(a,c,d)||pointOnSegment(b,c,d)||pointOnSegment(c,a,b)||pointOnSegment(d,a,b)}
function polygonTouchesShared(polygon,shared){
 if(shared.length===1)return pointInPolygon(shared[0],polygon);
 if(shared.some(p=>pointInPolygon(p,polygon))||polygon[0].some(p=>pointInRing(p,shared)||pointOnRing(p,shared)))return true;
 return polygon.some(ring=>ring.some((a,i)=>shared.some((b,j)=>segmentsIntersect(a,ring[(i+1)%ring.length],b,shared[(j+1)%shared.length]))));
}
function geometryTouchesShared(geometry,shared){const polygons=geometry?.type==='Polygon'?[geometry.coordinates]:geometry?.type==='MultiPolygon'?geometry.coordinates:[];return polygons.some(p=>polygonTouchesShared(p,shared))}
function groupSharedArea(group){
 const observations=group.flatMap(r=>[{center:r.map_point,radius_m:Number(r.radius_m)||0},...(r.radius_observations||[]).filter(o=>o.source==='earlier Airbnb scrape'&&Array.isArray(o.center)),...(platformLocations[r.id]||[]).filter(o=>/same listing/i.test(o.relation||''))]).filter(o=>Array.isArray(o.center)&&Number(o.radius_m)>0);
 if(observations.length<1)return null;
 let area=circleRing({map_point:observations[0].center,radius_m:observations[0].radius_m});
 for(const obs of observations.slice(1)){area=clipConvex(area,circleRing({map_point:obs.center,radius_m:obs.radius_m}));if(area.length<3)return []}
 return area;
}
async function filterSharedCandidates(rows,group){
 const area=groupSharedArea(group);if(area===null)return {rows,shared:false};if(!area.length)return {rows:[],shared:true};
 const index=parcelIndex||(parcelIndex=await fetch('data/parcels/index.json').then(r=>{if(!r.ok)throw Error('Parcel index unavailable');return r.json()}));
 const xs=area.map(p=>p[0]),ys=area.map(p=>p[1]),files=new Set();
 for(let x=Math.floor(Math.min(...xs)*50);x<=Math.floor(Math.max(...xs)*50);x++)for(let y=Math.floor(Math.min(...ys)*50);y<=Math.floor(Math.max(...ys)*50);y++){const file=index.tiles[`${x},${y}`];if(file)files.add(file)}
 const tiles=await Promise.all([...files].map(file=>{if(!candidateTileCache.has(file))candidateTileCache.set(file,fetch('data/parcels/'+file).then(r=>{if(!r.ok)throw Error('Parcel tile unavailable');return r.json()}).catch(e=>{candidateTileCache.delete(file);throw e}));return candidateTileCache.get(file)}));
 const wanted=new Set(rows.map(r=>pin(r.parcel_pin))),matches=new Set();
 for(const tile of tiles)for(const feature of tile.features||[]){const key=pin(feature.properties?.PIN);if(wanted.has(key)&&!matches.has(key)&&geometryTouchesShared(feature.geometry,area))matches.add(key)}
 return {rows:rows.filter(r=>matches.has(pin(r.parcel_pin))),shared:true};
}
function distanceToParcel(center,geometry){
 const point=[center[1],center[0]],polygons=geometry?.type==='Polygon'?[geometry.coordinates]:geometry?.type==='MultiPolygon'?geometry.coordinates:[];
 if(polygons.some(p=>pointInPolygon(point,p)))return {distance:0,contains:true};
 const sx=111320*Math.cos(center[0]*Math.PI/180),sy=110574;let minimum=Infinity;
 for(const poly of polygons)for(const ring of poly)for(let i=0;i<ring.length;i++){
  const a=ring[i],b=ring[(i+1)%ring.length],ax=(a[0]-point[0])*sx,ay=(a[1]-point[1])*sy,bx=(b[0]-point[0])*sx,by=(b[1]-point[1])*sy,dx=bx-ax,dy=by-ay,t=Math.max(0,Math.min(1,-(ax*dx+ay*dy)/(dx*dx+dy*dy||1)));
  minimum=Math.min(minimum,Math.hypot(ax+t*dx,ay+t*dy));
 }
 return {distance:minimum,contains:false};
}
async function annotateCandidateDistances(rows,record){
 if(!Array.isArray(record?.map_point)||!rows.length)return rows;
 const index=parcelIndex||(parcelIndex=await fetch('data/parcels/index.json').then(r=>{if(!r.ok)throw Error('Parcel index unavailable');return r.json()})),files=new Set();
 for(const c of rows){if(!c.bounds)continue;const [[south,west],[north,east]]=c.bounds;for(let x=Math.floor(west*50);x<=Math.floor(east*50);x++)for(let y=Math.floor(south*50);y<=Math.floor(north*50);y++){const f=index.tiles[`${x},${y}`];if(f)files.add(f)}}
 const tiles=await Promise.all([...files].map(file=>{if(!candidateTileCache.has(file))candidateTileCache.set(file,fetch('data/parcels/'+file).then(r=>{if(!r.ok)throw Error('Parcel tile unavailable');return r.json()}).catch(e=>{candidateTileCache.delete(file);throw e}));return candidateTileCache.get(file)}));
 const wanted=new Set(rows.map(c=>pin(c.parcel_pin))),distances=new Map();
 for(const tile of tiles)for(const f of tile.features||[]){const key=pin(f.properties?.PIN);if(wanted.has(key)&&!distances.has(key))distances.set(key,distanceToParcel(record.map_point,f.geometry))}
 return rows.map(c=>{const d=distances.get(pin(c.parcel_pin));return d&&Number.isFinite(d.distance)?{...c,distance_m:d.distance,contains_center:d.contains}:c});
}
