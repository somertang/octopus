// 连接本地前端；所有业务请求在浏览器内拦截，不读取或修改开发库。
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = process.env.UI_ORIGIN || 'http://127.0.0.1:5173';
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw Error('只允许本地前端');
const browser = await chromium.launch({channel: 'chrome', headless: true});
const context = await browser.newContext({viewport:{width:800,height:560},serviceWorkers:'block'});
const account = {id:'fixture',slug:'dy-fixture',name:'绑定样本',platform:'douyin',platformLabel:'抖音',status:'active',workspaceId:'s',ch:'测',codePrefix:'EP',nextNo:1,specsCount:0,contentsCount:0,platformUserId:'sec-fixture-bound'};
const space = {id:'s',slug:'s',name:'隔离空间',accounts:[account],pendingCount:0,styleRefAssetIds:[],sortOrder:1,lastPath:'/topics'};
const catalog = {gateways:[{id:'g',name:'测试网关',baseUrl:'https://example.invalid',hasApiKey:true,protocol:'openai',requestProtocol:'chat_completions'}],models:['alias-a','alias-b'].map(s=>({key:s,modelId:s,gatewayId:'g',category:'text',provider:'测试'})),defaults:Object.fromEntries(['text','image','speech','video','transcription'].map(k=>[k,{gatewayId:null,modelKey:null}]))};
let mode='match', reads=0, posts=0, patches=0, failNext=false;
function snapshot(){return {day:'2026-11-20',collectedAt:'2026-11-20T12:30:00Z',payload:{source:mode==='unknown'?undefined:{secUid:mode==='conflict'?'sec-fixture-other':account.platformUserId,nickname:'来源样本'},douyinId:'778899',period:'2026-11-14 至 2026-11-20',overview:[{label:'播放量',value:0},{label:'互动率',value:null}]}};}
const page=await context.newPage(); page.setDefaultTimeout(5000);
const exceptions=[];page.on('pageerror',e=>exceptions.push(e.message));
await context.route('**/*', async r=>{
 const u=new URL(r.request().url()), p=u.pathname;
 if(u.origin!==origin)return r.abort();
 if(!p.startsWith('/api/'))return r.continue();
 const result=(json,status=200)=>r.fulfill({status,json});
 if(p==='/api/accounts')return result({accounts:[account],relations:[]});
 if(p==='/api/spaces')return result({spaces:[space]});
 if(p==='/api/settings')return result({lastAccount:account.slug,gateway:{costApprovalThresholdUsd:1,modelPrices:{}},ui:{},flags:{}});
 if(p==='/api/topics')return result({topics:[]});
 if(p==='/api/model-catalog')return result(catalog);
 if(p==='/api/model-catalog/defaults'){patches++;Object.assign(catalog.defaults.text,r.request().postDataJSON());return result(catalog);}
 if(p==='/api/dashboard/login-status')return result({ok:true,loggedIn:true,identity:'不能给历史快照作证的昵称'});
 if(p==='/api/dashboard/snapshots'){reads++;if(mode==='error'||failNext){failNext=false;return result({ok:false,error:'模拟读取失败'},503);}return result({ok:true,accountSlug:account.slug,snapshots:mode==='empty'?{}:{works:snapshot()}});}
 if(p==='/api/dashboard/collect'){posts++;await new Promise(resolve=>setTimeout(resolve,150));return result({ok:true,results:{works:{ok:true},fans:{ok:false,error:'模拟平台超时'}}});}
 if(p.includes('doctor'))return result({ok:true,report:{overall:'ok',items:[]}});
 return result({ok:true,items:[],topics:[],sources:[],checks:[],accounts:[],relations:[],tasks:[],events:[]});
});
const go=(s)=>page.goto(origin+s,{waitUntil:'domcontentloaded'});
const dashboard=()=>go('/dashboard/douyin/works');
const visible=(s)=>page.getByText(s,{exact:false}).last().waitFor({state:'visible'});
async function widthOK(route,width){
 await page.setViewportSize({width,height:width===800?560:850});await go(route);
 await page.locator('main h1').first().waitFor();
 const dims=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));assert.ok(dims.scroll<=dims.width+1,JSON.stringify({route,width,...dims}));
}
try{
 if(!process.env.UI_ONLY || process.env.UI_ONLY==='dashboard'){
 for(const [key,msg] of [['match','来源已核实'],['conflict','账号不一致'],['unknown','来源未核实']]){mode=key;await dashboard();await visible(msg);assert.equal(await page.locator('dt').filter({hasText:'播放量'}).locator('+ dd').innerText(),'0');assert.equal(await page.locator('dt').filter({hasText:'互动率'}).locator('+ dd').innerText(),'未记录');}
 mode='error';await dashboard();await visible('读取快照失败');assert.equal(await page.getByText('暂无作品快照').count(),0);
 const before=reads;mode='empty';await page.getByRole('button',{name:'重试读取'}).click();await visible('暂无作品快照');assert.equal(posts,0);assert.equal(reads,before+1);
 mode='match';await page.getByRole('button',{name:'立即采集'}).evaluate(b=>{b.click();b.click()});await visible('部分采集失败');await visible('来源已核实');assert.equal(posts,1);
 failNext=true;await page.getByRole('button',{name:'采集两个看板'}).click();await visible('保留上次读取的数据');await visible('来源已核实');assert.equal(posts,2);
 await page.getByRole('button',{name:'重试读取'}).click();await page.getByText('保留上次读取的数据',{exact:false}).waitFor({state:'detached'});assert.equal(posts,2);
 console.log('抖音：匹配/冲突/未知、0/缺失、读取重试、空态、连点去重、部分成功与旧数据保留通过');
 }
 if(!process.env.UI_ONLY || process.env.UI_ONLY==='layout'){
 for(const w of [390,800,1280,1440,640])for(const path of ['/dashboard/douyin/works','/topics','/settings'])await widthOK(path,w);
 console.log('布局：三个页面的四个指定宽度与 640 CSS px 重排无整页横滚');
 }
 if(!process.env.UI_ONLY || process.env.UI_ONLY==='controls'){
 await page.setViewportSize({width:800,height:560});await go('/topics');const create=page.getByRole('button',{name:'新建选题',exact:true});await create.waitFor();await create.click();await page.getByRole('button',{name:'创建',exact:true}).click();assert.equal(await page.locator('#new-topic-title').getAttribute('aria-invalid'),'true');assert.ok(await page.locator('#new-topic-title').evaluate(n=>n===document.activeElement));
 await go('/settings');const opener=page.locator('main [aria-haspopup="listbox"]').first();await opener.waitFor();assert.ok((await opener.boundingBox()).y<560,'默认配置未出现在首屏');await opener.focus();await page.keyboard.press('Enter');const field=page.getByRole('combobox').filter({visible:true}).last();await field.fill('alias-b');await page.keyboard.press('Escape');assert.equal(patches,0);assert.ok(await opener.evaluate(n=>n===document.activeElement));await page.keyboard.press('Enter');await field.fill('alias-b');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await page.waitForFunction(()=>!document.querySelector('[role="listbox"]'));assert.equal(patches,1);assert.equal(catalog.defaults.text.modelKey,'alias-b');
 console.log('控件：新建首错聚焦、800×560 默认配置、模型搜索、键盘取消/提交通过');
 }
 assert.deepEqual(exceptions,[]);
}catch(e){console.error('当前主区：',(await page.locator('main').textContent().catch(()=>''))?.slice(0,950),'页面异常：',exceptions);throw e;}finally{await browser.close();}
