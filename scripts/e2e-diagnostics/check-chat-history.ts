// Run with bun --no-env-file scripts/e2e-diagnostics/check-chat-history.ts.
// Real modal, router, API routes and SQLite worker, with a disposable signed-in user.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { Hono } from "hono";
import { build } from "../../frontend/node_modules/esbuild/lib/main.js";
import { launchTestBrowser } from "./browser-runtime.mjs";
import { chatsRoutes } from "../../src/routes/chats.routes";
import { initDatabase, closeDatabase } from "../../src/db/connection";

const root = resolve(import.meta.dir, "../..");
const mocks: Record<string, string> = {
  "@/store": `const s={ modalProps:{characterId:'c',characterName:'Captain'},closeModal(){},activeChatId:null,personas:[] };
    export const useStore=fn=>fn(s);`,
  "@/hooks/useCharacterCatalog": "export const useCharacterCatalog=()=>[];",
  "@/lib/toast": "export const toast={};",
  "@/lib/downloads": "export function triggerBlobDownload(){}",
  "@/i18n": "export default { t: key=>key, language:'en' };",
  "@/lib/active-tab": "export const activeTab={assertActive(){},signal:new AbortController().signal};",
  "@/lib/shared-read": "export function invalidateSharedReads(){}",
  "@/lib/displayPerformance": "export const beginApiRead=()=>()=>{};",
  // Rich Markdown has its own read-only rendering tests.
  "./MessageContent": "export default function MessageContent({content}){return content}",
};

const bundle = await build({
  absWorkingDir: root, tsconfig: join(root,"frontend/tsconfig.json"), outfile:"test.js",
  bundle:true, write:false, format:"iife", jsx:"automatic",
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
  stdin: { resolveDir: join(root,"frontend"), loader:"tsx", contents: `
    import {createRoot} from 'react-dom/client'
    import {MemoryRouter, Routes, Route, useNavigate} from 'react-router'
    import {createInstance} from 'i18next'
    import {I18nextProvider,initReactI18next} from 'react-i18next'
    import en from './src/i18n/locales/en/modals.json'
    import de from './src/i18n/locales/de/modals.json'
    import common from './src/i18n/locales/en/common.json'
    import chat from './src/i18n/locales/en/chat.json'
    import deCommon from './src/i18n/locales/de/common.json'
    import deChat from './src/i18n/locales/de/chat.json'
    import Picker from './src/components/modals/ChatPickerModal'
    import Manage from './src/components/modals/ManageChatsModal'
    import Global from './src/components/modals/AllChatsSearchModal'
    import Context from './src/components/chat/ChatHistoryWindow'
    import {chatHistoryPath} from './src/lib/chatHistoryPath'
    import './src/theme/reset.css'
    function Home(){
      const navigate=useNavigate(), open=(chat,id,query)=>navigate(chatHistoryPath(chat,id),{state:{historyQuery:query}})
      if(window.surface==='manage')return <Manage/>
      if(window.surface==='global')return <Global onSelect={open} onClose={()=>{}}/>
      return <Picker characterId="c" characterName="Captain" onSelect={open} onDismiss={()=>{}}/>
    }
    const i=createInstance();i.use(initReactI18next).init({lng:window.lang,resources:{en:{modals:en,common,chat},de:{modals:de,common:deCommon,chat:deChat}}}).then(()=>{
      createRoot(document.getElementById('root')).render(<I18nextProvider i18n={i}><MemoryRouter>
        <Routes><Route path="/" element={<Home/>}/><Route path="/chat/:chatId/history/:messageId" element={<Context/>}/>
        <Route path="/chat/:chatId" element={<p>Live tail</p>}/></Routes></MemoryRouter></I18nextProvider>)
    })
  `},
  plugins:[{name:"boundaries",setup(b){
    b.onResolve({filter:/.*/}, args => args.path in mocks ? {path:args.path,namespace:"fixture"} : undefined);
    b.onLoad({filter:/.*/,namespace:"fixture"}, args => ({contents:mocks[args.path]}));
  }}],
});
const js = bundle.outputFiles!.find(file => file.path.endsWith(".js"))!.text;
const css = bundle.outputFiles!.find(file => file.path.endsWith(".css"))!.text;
const dir = mkdtempSync(join(tmpdir(),"lumiverse-picker-ui-"));
const app = new Hono();
app.use("*", async (c,next) => { c.set("userId","owner"); await next(); });
app.route("/api/v1/chats", chatsRoutes);
try {
  const db = initDatabase(join(dir,"fixture.db"));
  db.exec(`CREATE TABLE characters(id TEXT PRIMARY KEY,user_id TEXT,name TEXT);
    CREATE TABLE chats(id TEXT PRIMARY KEY,user_id TEXT,character_id TEXT,name TEXT,created_at INT,updated_at INT,metadata TEXT);
    CREATE TABLE messages(id TEXT PRIMARY KEY,chat_id TEXT,index_in_chat INT,name TEXT,content TEXT,swipes TEXT,swipe_id INT,extra TEXT,is_user INT);
    CREATE INDEX chat_order ON messages(chat_id,index_in_chat);
    CREATE TABLE settings(user_id TEXT,key TEXT,value TEXT);
    INSERT INTO characters VALUES('c','owner','Captain')`);
  db.transaction(() => {
    for (let i=0; i<60; i++) {
      db.query("INSERT INTO chats VALUES(?,?,?,?,1,?,'{}')").run("c"+i,"owner","c","Story "+i,100-i);
    }
    for (let i=0; i<100; i++) {
      db.query("INSERT INTO messages VALUES(?,?,?,?,?,'[]',0,'{}',0)").run("m"+i,"c0",i,"Pilot","Needle "+i);
    }
  })();
  for (const engine of ["chromium","webkit"]) {
    const browser = await launchTestBrowser(engine);
    try {
      for (const [width,height,scale,lang] of [[390,844,1,"en"],[320,350,1,"en"],[568,285,1,"de"],[390,460,1.25,"de"],[1280,800,1,"en"]] as const) {
        for (const surface of ["picker","manage","global"]) {
          const page = await browser.browser.newPage({viewport:{width,height},hasTouch:width<700});
          page.setDefaultTimeout(6000);
          const errors: string[] = [];
          let reads=0;
          page.on("pageerror",e=>errors.push(e.message));
          await page.route("http://fixture.local/**",async route=>{
            const url = route.request().url();
            if (url.includes("/api/v1/")) {
              if (url.includes("history-search")) reads++;
              const response = await app.request(url);
              await route.fulfill({status:response.status,contentType:"application/json",body:await response.text()});
            } else await route.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
          });
          await page.goto("http://fixture.local/");
          await page.evaluate(state=>Object.assign(window,state),{surface,lang});
          await page.addStyleTag({content:css+`:root{--lumiverse-ui-scale:${scale}}`});
          await page.addScriptTag({content:js});
          const input=page.getByRole("searchbox");
          await input.waitFor();
          await page.waitForTimeout(300);
          assert.equal(await input.evaluate(el=>el===document.activeElement),false);
          const y=() => input.evaluate(el=>el.getBoundingClientRect().y);
          const openingY=await y();
          if(surface!=="global") {
            await input.fill("absent");
            await page.locator(surface === "manage" ? '[class*="ManageChatsModal_empty"]' : 'p[role="status"]').waitFor();
            assert.equal(reads,0);
            assert.ok(Math.abs(await y()-openingY)<1);
          }
          await page.getByRole("combobox").selectOption("messages");
          if (width === 390 && height === 844) {
            await input.dispatchEvent("compositionstart");
            await input.fill("Tokyo");
            await page.waitForTimeout(220);
            assert.equal(reads,0);
            await input.dispatchEvent("compositionend");
            await page.getByText("No results",{exact:true}).waitFor();
            assert.equal(reads,1);
          }
          const beforeShort = reads;
          await input.fill("Ne");
          await page.waitForTimeout(200);
          assert.equal(reads,beforeShort);
          await input.press("Enter");
          const hits=page.locator('button[class*="ChatHistorySearch_hit"]');
          await hits.first().waitFor();
          assert.equal(await hits.count(),25);
          await input.fill("absent"); await input.fill("Needle");
          await hits.first().waitFor();
          assert.ok(Math.abs(await y()-openingY)<1);
          await page.getByRole("button",{name:lang === "de" ? "Nächste Seite" : "Next page"}).click();
          await hits.first().filter({hasText:"Needle 74"}).waitFor();
          if(height===844) {
            await input.focus(); await page.setViewportSize({width,height:420});
            await input.fill("absent"); await page.getByText("No results",{exact:true}).waitFor();
            const shortY=await y();await input.fill("Needle");await hits.first().waitFor();
            assert.ok(Math.abs(await y()-shortY)<1);
            await page.setViewportSize({width,height});assert.ok(Math.abs(await y()-openingY)<1);
          }
          const rect=await input.evaluate(el=>{
            const modal=el.closest('[data-liquid-glass-surface]')!;
            return [modal.scrollWidth-modal.clientWidth,window.scrollY,el.getBoundingClientRect().width];
          });
          assert.ok(rect[0]<=1 && rect[1]===0 && rect[2]>60,JSON.stringify(rect));
          await hits.first().click();
          const selected=page.locator('article[class*="match"]');
          await selected.waitFor();assert.match(await selected.innerText(),/Needle/);
          assert.ok(await page.locator("article").count()<=11);
          await page.getByRole("button",{name:lang === "de" ? "Vorherige Seite" : "Previous page"}).click();
          await selected.waitFor();
          await page.locator("section header button").click();
          await page.getByText("Live tail").waitFor();
          assert.deepEqual(errors,[]);
          console.log(engine,surface,width,height,scale,"passed");
          await page.close();
        }
      }
    } finally { await browser.close(); }
  }
} finally { closeDatabase(); rmSync(dir,{recursive:true,force:true}); }
// Importing the full chat routes also starts background app maintenance timers.
// The fixture's browser, connection and worker have already been closed.
process.exit(0);
