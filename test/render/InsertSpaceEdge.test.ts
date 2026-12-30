import {beforeAll,afterAll,it,expect} from "vitest";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";
import {readFileSync,writeFileSync} from "node:fs";
import {chromium,type Browser} from "playwright";
declare const process:{env:Record<string,string|undefined>};
let browser:Browser,script:string;
const root=fileURLToPath(new URL("../../",import.meta.url));
beforeAll(async()=>{
 script=(await build({entryPoints:[root+"test/render/noteViewportCameraPage.ts"],bundle:true,write:false,format:"iife",platform:"browser",alias:{obsidian:root+"test/render/iphoneObsidianStub.ts"}})).outputFiles[0]!.text;
 browser=await chromium.launch({headless:true});
});
afterAll(async()=>{await browser?.close();});

async function mounted(){
 const page=await browser.newPage({viewport:{width:1400,height:1100}});
 await page.setContent("<!doctype html><body></body>");
 await page.addStyleTag({content:readFileSync(root+"styles.css","utf8")+readFileSync(root+"test/render/noteViewportCamera.css","utf8")});
 await page.addScriptTag({content:script});return page;
}

const CHUNK=64;
const CLIP_LEVELS=16;
const CELLS=[
 {name:"tower",scroll:400,contactY:400,options:{tallBottom:1050,room:3000},aboveBand:true},
 {name:"short",scroll:100,contactY:119,options:{},aboveBand:false},
] as const;

it.each(CELLS)("makes the picture once for a downward drag from a line inside a tall drawing: $name",async cell=>{
 const page=await mounted();try{
  const moves=Array.from({length:40},(_,i)=>2*(i+1));
  const r=await page.evaluate(([moves,c])=>(window as any).insertSpaceProbe(1,1,c.scroll,false,{shortText:"",tall:true,contactY:c.contactY,...c.options,moves,dy:80,pictures:true}),[moves,cell] as const);
  if(process.env.HW_ISE_OUT)writeFileSync(`${process.env.HW_ISE_OUT}.${cell.name}.json`,JSON.stringify({scroll:r.before.scroll,scale:r.scale,origin:r.origin,contact:r.contact,pictures:r.pictures,moves:r.moves.map((m:any)=>({dy:m.dy,total:m.total,pictures:m.pictures})),down:r.down.ids,cut:r.down.cut},null,1));
  const p=r.pictures,k=p.down.cam.zoom*p.down.backing;
  expect(r.down.cut).toBeCloseTo(cell.contactY,6);
  expect(r.down.ids).toContain("tall");
  expect(p.down.box.y<p.down.cam.y).toBe(cell.aboveBand);
  expect(p.down.picture).toBe(1);
  for(const move of r.moves){
   expect(move.total).toBeCloseTo(move.dy,6);
   expect(move.pictures.picture,`pictures after the move to ${move.dy}`).toBe(1);
  }
  expect(r.moves.at(-1).pictures.rows).toBeLessThanOrEqual(Math.ceil(Math.round(80*k)/CHUNK)+1);
  if(cell.aboveBand)expect(p.look.inkedRevealed).toBeGreaterThan(0);
  expect(p.look.maxPremult).toBeLessThanOrEqual(CLIP_LEVELS);
  expect(r.after.strokes.map((s:any)=>s.id)).toEqual(r.before.strokes.map((s:any)=>s.id));
  for(let i=0;i<r.before.strokes.length;i++){
   const dy=r.down.ids.includes(r.before.strokes[i].id)?80:0;
   expect(r.after.strokes[i].points).toEqual(r.before.strokes[i].points.map((q:any)=>({...q,y:q.y+dy})));
  }
 }finally{await page.close();}
});

it("makes the picture lazily: at pen-down the low cursor sits at the canvas top and no row above the band is rastered",async()=>{
 const cell=CELLS[0],page=await mounted();try{
  const r=await page.evaluate(([c])=>(window as any).insertSpaceProbe(1,1,c.scroll,false,{shortText:"",tall:true,contactY:c.contactY,...c.options,moves:[2],dy:80,pictures:true}),[cell] as const);
  const down=r.pictures.down,s=down.state;
  expect(down.box.y<down.cam.y,"premise: the moving box's top is above the band's top").toBe(true);
  expect(s.top,"premise: the picture's window starts above the canvas top").toBeLessThan(0);
  expect(s.lo,"the low cursor started at the window's top instead of the canvas top").toBeCloseTo(Math.max(s.top,0),6);
  expect(s.done-s.lo,"rows rastered at pen-down reach above the band or past what it shows").toBeLessThanOrEqual(down.tailH+CHUNK);
 }finally{await page.close();}
});

