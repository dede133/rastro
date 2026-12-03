'use client';
import { useEffect,useRef,useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Map as LibreMap,GeoJSONSource } from 'maplibre-gl';
import type { Position,PublicZone,NoticeKind } from '../shared/cases.ts';
import { mapFailureMessage } from '../shared/maps.ts';

type Zone=PublicZone & {id?:string;case_kind?:NoticeKind};
type Props={zones:Zone[];selectedPoint?:Position;onPick?:(point:Position)=>void};
const emptyStyle={version:8 as const,sources:{},layers:[{id:'background',type:'background' as const,paint:{'background-color':'#e8eee9'}}]};
function features(zones:Zone[],point?:Position) {
  return {type:'FeatureCollection' as const,features:[
    ...zones.map(zone=>({type:'Feature' as const,properties:{id:zone.id??'',caseKind:zone.case_kind??'loss'},geometry:zone.cell})),
    ...zones.map(zone=>({type:'Feature' as const,properties:{id:zone.id??'',caseKind:zone.case_kind??'loss'},geometry:zone.center})),
    ...(point?[{type:'Feature' as const,properties:{id:'',privateSelection:true},geometry:{type:'Point' as const,coordinates:[point.longitude,point.latitude]}}]:[]),
  ]};
}
function frameZones(instance:LibreMap,zones:Zone[]) {
  const coordinates=zones.flatMap(zone=>zone.cell.coordinates.flat());
  if(!coordinates.length)return;
  instance.fitBounds([[Math.min(...coordinates.map(p=>p[0])),Math.min(...coordinates.map(p=>p[1]))],
    [Math.max(...coordinates.map(p=>p[0])),Math.max(...coordinates.map(p=>p[1]))]],{padding:40,maxZoom:14,animate:false});
}
export function MapView({zones,selectedPoint,onPick}:Props) {
  const container=useRef<HTMLDivElement>(null),map=useRef<LibreMap|null>(null);
  const latest=useRef({zones,selectedPoint,onPick});
  const previousZones=useRef('');
  const [problem,setProblem]=useState(''),[ready,setReady]=useState(false),[attempt,setAttempt]=useState(0);
  const router=useRouter();
  useEffect(()=>{latest.current={zones,selectedPoint,onPick};const source=map.current?.getSource('zones') as GeoJSONSource|undefined;
    const signature=JSON.stringify(zones.map(zone=>zone.cell));
    // Encuadrar antes de setData: la carga de la fuente hace que isStyleLoaded sea false.
    if(source&&map.current&&signature!==previousZones.current)frameZones(map.current,zones);
    previousZones.current=signature;
    source?.setData(features(zones,selectedPoint));
  },[zones,selectedPoint,onPick]);
  useEffect(()=>{
    let disposed=false,instance:LibreMap|undefined,resize:ResizeObserver|undefined;
    async function open() {
      try {
        const [lib,response]=await Promise.all([import('maplibre-gl'),fetch('/api/map-config',{cache:'no-store'})]);
        if(!response.ok)throw new Error();
        const config=await response.json();
        if(disposed||!container.current)return;
        setProblem(config.configured?'':latest.current.onPick?'Mapa base sin configurar. Las zonas se muestran sin calles de referencia; puedes introducir coordenadas.':'Mapa base sin configurar. La zona se muestra sin calles de referencia. Puedes consultar los avisos en el listado.');
        lib.setWorkerUrl('/api/map-worker?v='+lib.getVersion());
        instance=new lib.Map({container:container.current,style:config.configured?config.styleUrl:emptyStyle,
          center:[2.1734,41.3851],zoom:11,attributionControl:{compact:false},locale:{'NavigationControl.ZoomIn':'Acercar mapa','NavigationControl.ZoomOut':'Alejar mapa'}});
        map.current=instance;
        // Grid layout can settle after MapLibre is created. Track the container,
        // including changes that do not trigger a window resize.
        resize=new ResizeObserver(()=>{
          if(disposed||!instance)return;
          instance.resize();
          if(instance.isStyleLoaded())frameZones(instance,latest.current.zones);
        });
        resize.observe(container.current);
        instance.addControl(new lib.NavigationControl({showCompass:false}),'top-right');
        if(config.configured) {
          // El logo es obligatorio en el plan Free; conservar también la atribución del estilo.
          const logo=document.createElement('a');logo.href='https://www.maptiler.com/';logo.target='_blank';logo.rel='noopener noreferrer';logo.className='maptiler-logo';
          const image=document.createElement('img');image.src='https://api.maptiler.com/resources/logo.svg';image.alt='MapTiler';image.width=100;image.height=30;logo.append(image);
          instance.addControl({onAdd:()=>logo,onRemove:()=>logo.remove()},'bottom-left');
        }
        instance.getCanvas().setAttribute('aria-label','Mapa. Usa las flechas para desplazarte y + o − para acercarte o alejarte.');
        instance.on('error',event=>{if(!disposed){const error=event.error;const status='status' in error&&typeof error.status==='number'?error.status:undefined;
          setProblem(mapFailureMessage(status)+(latest.current.onPick?' Puedes introducir las coordenadas.':' Puedes consultar los avisos en el listado.'));}});
        instance.on('dataloading',()=>{if(!disposed)setReady(false);});
        instance.on('movestart',()=>{if(!disposed)setReady(false);});
        instance.on('idle',()=>{if(!disposed)setReady(true);});
        instance.on('load',()=>{
          if(disposed||!instance)return;
          instance.addSource('zones',{type:'geojson',data:features(latest.current.zones,latest.current.selectedPoint)});
          instance.addLayer({id:'public-zones',type:'fill',source:'zones',filter:['==','$type','Polygon'],paint:{'fill-color':['match',['get','caseKind'],'finding','#65451e','sighting','#364870','#315d47'],'fill-opacity':0.18}});
          instance.addLayer({id:'zone-boundary',type:'line',source:'zones',filter:['==','$type','Polygon'],paint:{'line-color':['match',['get','caseKind'],'finding','#65451e','sighting','#364870','#315d47'],'line-width':2}});
          instance.addLayer({id:'public-centers',type:'circle',source:'zones',filter:['all',['==','$type','Point'],['!=','caseKind','sighting']],paint:{'circle-radius':['match',['get','caseKind'],'finding',9,7],'circle-color':['case',['has','privateSelection'],'#a95520',['match',['get','caseKind'],'finding','#fff','#315d47']],'circle-stroke-width':['match',['get','caseKind'],'finding',4,2],'circle-stroke-color':['match',['get','caseKind'],'finding','#65451e','#fff']}});
          instance.addImage('sighting-diamond',{width:20,height:20,data:new Uint8Array(Array.from({length:400},(_,i)=>{const x=i%20,y=Math.floor(i/20);return Math.abs(x-9.5)+Math.abs(y-9.5)<=9?[54,72,112,255]:[0,0,0,0];}).flat())});
          instance.addLayer({id:'sighting-centers',type:'symbol',source:'zones',filter:['all',['==','$type','Point'],['==','caseKind','sighting']],layout:{'icon-image':'sighting-diamond','icon-allow-overlap':true}});
          frameZones(instance,latest.current.zones);
        });
        instance.on('click',event=>{
          if(latest.current.onPick)latest.current.onPick({longitude:event.lngLat.lng,latitude:event.lngLat.lat});
          else {
            if(!instance?.getLayer('public-centers'))return;
            const hit=instance?.queryRenderedFeatures(event.point,{layers:['public-centers','sighting-centers']})[0];
            if(hit?.properties?.id)router.push('/avisos/'+encodeURIComponent(hit.properties.id));
          }
        });
      } catch {if(!disposed)setProblem(latest.current.onPick?'El mapa no está disponible en este navegador. Introduce las coordenadas.':'El mapa no está disponible en este navegador. Puedes leer la ficha y usar el listado.');}
    }
    void open();
    return()=>{disposed=true;resize?.disconnect();instance?.remove();map.current=null;};
  },[attempt,router]);
  return <div className="map-block">
    {problem&&<p className="map-notice" role="status">{problem}</p>}
    <div ref={container} className="map-canvas" data-map-ready={ready} />
    {!onPick&&<ul className="map-legend" aria-label="Tipos de aviso"><li><span className="type-symbol loss" aria-hidden="true"/>Pérdida · círculo verde lleno</li><li><span className="type-symbol finding" aria-hidden="true"/>Hallazgo · círculo marrón hueco</li><li><span className="type-symbol sighting" aria-hidden="true"/>Avistamiento · rombo azul</li></ul>}
    <p className="hint">Ubicación pública aproximada de 500 × 500 m.{onPick?' El punto naranja es tu selección privada. Desplaza el mapa con las flechas y usa el botón para elegir su centro.':zones.length===1?' El punto representa el centro de esta zona, no un lugar preciso.':' Abre los avisos desde el listado.'}</p>
    <div className="map-actions">
      {onPick&&<button type="button" disabled={!ready} className="secondary" onClick={()=>{const center=map.current?.getCenter();if(center)onPick({longitude:center.lng,latitude:center.lat});}}>Usar centro del mapa</button>}
      {problem&&<button type="button" className="secondary" onClick={()=>{setReady(false);setProblem('');setAttempt(value=>value+1);}}>Reintentar mapa</button>}
    </div>
  </div>;
}
