const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1100,height:600}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let status={running:true,connected:true,metrics:{rms:.1,peak:.3,decoded_frames:42}},requests=0,fail=false;
  const section=fs.readFileSync(path.join(root,'static/index.html'),'utf8').split('<div class="settings-section" data-settings-key="rf-ports"')[1].split('<div id="cfg-rf-ports-list"')[0];
  await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.pathname.startsWith('/static/'))return route.fulfill({path:path.join(root,url.pathname)});
   if(url.pathname==='/api/modem/status'){requests++;return fail?route.fulfill({status:503,json:{message:'offline'}}):route.fulfill({json:status});}
   if(url.pathname.startsWith('/api/modem/'))throw Error('Unexpected modem control request');
   return route.fulfill({contentType:'text/html',body:`<!doctype html><html class="operator-authenticated"><head><link rel="stylesheet" href="/static/css/operator-auth.css"><style>body{background:#15191b;color:#dce8ed;font:15px system-ui;padding:30px}h3{color:#48dbff}.settings-row{display:grid;gap:14px}button{padding:14px;background:#30383c;color:#dce8ed;border:1px solid #485056;border-radius:24px}.settings-note{color:#8294a0}</style><script>window.pvOperator={authenticated:true,ready:Promise.resolve()};</script><script src="/static/js/software-modem.js"></script></head><body><div class="settings-section" data-settings-key="rf-ports"${section}</div></body></html>`});
  });
  await page.goto('http://propview.test/');
  const meter=page.locator('#settings-modem-level'),text=page.locator('#settings-modem-level-text');
  await page.waitForFunction(()=>document.querySelector('#settings-modem-level-text').textContent.includes('Decoded: 42'));
  assert.equal(await meter.evaluate(x=>x.value),-20);assert.equal(await page.locator('#software-modem-dialog').evaluate(x=>x.open),false);
  fs.mkdirSync(path.join(root,'.preview'),{recursive:true});await page.screenshot({path:path.join(root,'.preview/modem-settings.png')});
  status={...status,metrics:{rms:0,peak:0,decoded_frames:43}};
  await page.waitForFunction(()=>document.querySelector('#settings-modem-level-text').textContent.includes('Decoded: 43'));
  assert.equal(await meter.evaluate(x=>x.value),-70);
  status={running:false,connected:false};await page.waitForFunction(()=>document.querySelector('#settings-modem-level-text').textContent.includes('Stopped'));
  status={running:true,connected:true,metrics:{rms:.5,peak:1},transmit:{active:true}};
  await page.waitForFunction(()=>document.querySelector('#settings-modem-level-text').textContent.includes('Transmitting'));
  status.transmit.active=false;await page.waitForFunction(()=>document.querySelector('#settings-modem-level-text').textContent.includes('CLIPPING'));
  status.last_error='Input disconnected';await page.waitForFunction(()=>document.querySelector('#settings-modem-level-text').textContent==='Input disconnected');
  fail=true;await page.waitForFunction(()=>document.querySelector('#settings-modem-level-text').textContent==='Modem status unavailable');assert.equal(await meter.evaluate(x=>x.value),-70);
  assert(requests>=7);assert.deepEqual(errors,[]);console.log('PASS: Settings live meter updates with setup closed; silence, stop, TX, clipping, error and offline states.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
