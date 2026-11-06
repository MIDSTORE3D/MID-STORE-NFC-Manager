const $=sel=>document.querySelector(sel);
let current=null, role=null, activeReader=null, busy=false, toastTimer;
function notify(msg,error=false){const t=$('#toast');t.textContent=msg;t.classList.toggle('error',error);t.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('visible'),4400);}
async function request(path,method='GET',data){const opts={method,credentials:'same-origin',headers:{'x-midstore-request':'1'}};if(data!==undefined){opts.headers['content-type']='application/json';opts.body=JSON.stringify(data)}const res=await fetch('/api/'+path,opts);const json=await res.json();if(!res.ok)throw new Error(json.error||'Erro no servidor');return json;}
function node(tag,className,text){const el=document.createElement(tag);if(className)el.className=className;if(text!==undefined)el.textContent=String(text);return el;}
function signedIn(me){role=me.role;$('#login-view').classList.add('hidden');$('#app-view').classList.remove('hidden');$('#account').replaceChildren();const btn=node('button','','Sair · '+me.username);btn.addEventListener('click',logout);$('#account').append(btn);document.querySelectorAll('.admin-only').forEach(el=>el.classList.toggle('hidden',role!=='admin'));switchTab('scan');if(role==='admin')reloadCounts();}
function signedOut(){$('#login-view').classList.remove('hidden');$('#app-view').classList.add('hidden');$('#account').replaceChildren();current=null;role=null;stopScan();document.querySelectorAll('.admin-only').forEach(el=>el.classList.add('hidden'));for(const id of ['#cart-list','#history-list','#seller-list'])$(id).replaceChildren();$('#cartridge-detail').classList.add('hidden');$('#manual-id').value='';$('#generated').classList.add('hidden');$('#generated-link').textContent='';$('#active-count').textContent='—';$('#blocked-count').textContent='—';switchTab('scan');}
async function logout(){try{await request('logout','POST',{})}catch{}signedOut();}
$('#login-form').addEventListener('submit',async e=>{e.preventDefault();const b=$('#login-form button');b.disabled=true;try{const me=await request('login','POST',{username:$('#username').value.trim(),password:$('#password').value});$('#password').value='';signedIn(me);}catch(e){notify(e.message,true)}finally{b.disabled=false;}});
async function reloadCounts(){if(role!=='admin')return;try{const d=await request('cartridges');$('#active-count').textContent=d.cartridges.filter(c=>c.status==='active').length;$('#blocked-count').textContent=d.cartridges.filter(c=>c.status==='blocked').length;}catch(e){notify(e.message,true)}}
async function lookup(id){id=String(id).toUpperCase().trim();if(!/^[A-F0-9]{32}$/.test(id))throw new Error('RG inválido: são 32 caracteres hexadecimais.');const r=await request('cartridge?id='+encodeURIComponent(id));current=r.cartridge;$('#cartridge-detail').classList.remove('hidden');$('#detail-id').textContent=current.id;$('#detail-game').textContent=current.game;const active=current.status==='active';$('#detail-status').textContent=active?'Ativado':'Bloqueado';$('#detail-status').classList.toggle('ok',active);$('#activate-button').classList.toggle('hidden',active);$('#detail-info').textContent=active?'Este cartucho já está liberado.':'Ative somente após confirmar o pagamento.';}
$('#lookup-form').addEventListener('submit',async e=>{e.preventDefault();try{await lookup($('#manual-id').value)}catch(e){notify(e.message,true)}});
$('#activate-button').addEventListener('click',async()=>{if(!current||busy)return;if(!confirm(`Confirmar venda e desbloquear o cartucho ${current.id} (${current.game})?`))return;busy=true;$('#activate-button').disabled=true;try{await request('activate','POST',{id:current.id});await lookup(current.id);reloadCounts();notify('Cartucho desbloqueado com sucesso!');}catch(e){notify(e.message,true)}finally{busy=false;$('#activate-button').disabled=false;}});
function extractId(value){const s=String(value).trim();try{const u=new URL(s);const match=u.pathname.match(/^\/c\/([a-f0-9]{32})\/?$/i);return match?.[1]?.toUpperCase()||null;}catch{return /^[a-f0-9]{32}$/i.test(s)?s.toUpperCase():null;}}
function stopScan(){if(activeReader){activeReader.onreading=null;activeReader.onreadingerror=null;activeReader=null;}$('#scan-button').disabled=false;$('#scan-button').textContent='◉ Ler NFC';}
$('#scan-button').addEventListener('click',async()=>{
 if(!('NDEFReader' in window)){notify('Este navegador não suporta Web NFC. Use Chrome no Android ou consulte pelo RG.',true);return;}
 stopScan();const reader=new NDEFReader();activeReader=reader;$('#scan-button').disabled=true;$('#scan-button').textContent='Aguardando cartucho…';
 reader.onreading=async event=>{
  if(busy)return;let id=null;
  for(const record of event.message.records){try{if(record.recordType==='url'||record.recordType==='absolute-url'||record.recordType==='text'){let decoded=new TextDecoder(record.encoding||'utf-8').decode(record.data);id=extractId(decoded);if(id)break;}}catch{}}
  if(!id){notify('Tag lida, mas não contém um link /c/RG válido.',true);return;}
  busy=true;stopScan();try{await lookup(id);notify('Cartucho identificado!');}catch(e){notify(e.message,true)}finally{busy=false;}
 };
 reader.onreadingerror=()=>notify('Falha ao ler tag. Tente novamente.',true);
 try{await reader.scan();}catch(e){stopScan();notify('Não foi possível iniciar NFC: '+e.message,true);}
});
const tabs=[...document.querySelectorAll('[data-tab]')];function switchTab(name){if(role!=='admin'&&name!=='scan')name='scan';stopScan();tabs.forEach(b=>b.classList.toggle('active',b.dataset.tab===name));for(const t of ['scan','list','history','admin'])$('#'+t+'-panel').classList.toggle('hidden',t!==name);if(name==='list')loadList();if(name==='history')loadHistory();if(name==='admin')loadSellers();}
tabs.forEach(b=>b.addEventListener('click',()=>switchTab(b.dataset.tab)));
async function loadList(){if(role!=='admin')return;try{const d=await request('cartridges');const wrap=$('#cart-list');wrap.replaceChildren();if(!d.cartridges.length)wrap.append(node('p','muted','Nenhum cartucho.'));for(const c of d.cartridges){const entry=node('div','record'),left=node('div');left.append(node('strong','',c.game),node('small','mono',c.id));const pill=node('span','pill'+(c.status==='active'?' ok':''),c.status==='active'?'Ativo':'Bloqueado');entry.append(left,pill);wrap.append(entry);}}catch(e){notify(e.message,true)}}
async function loadHistory(){if(role!=='admin')return;try{const d=await request('history');const wrap=$('#history-list');wrap.replaceChildren();if(!d.history.length)wrap.append(node('p','muted','Sem operações.'));for(const h of d.history){const entry=node('div','record'),left=node('div');left.append(node('strong','',`${h.action==='activate'?'Ativação • '+(h.game||'Cartucho'):h.action==='revoke'?'Bloqueio • '+(h.game||'Cartucho'):h.action.startsWith('seller_enabled:')?'Conta reativada • '+h.action.slice(15):h.action.startsWith('seller_disabled:')?'Conta bloqueada • '+h.action.slice(16):h.action.startsWith('seller_password_reset:')?'Senha redefinida • '+h.action.slice(22):h.action}`),node('small','',`${h.username||'Sistema'} · ${h.created_at} UTC`),node('small','mono',h.cartridge_id||''));entry.append(left);wrap.append(entry);}}catch(e){notify(e.message,true)}}
$('#create-form').addEventListener('submit',async e=>{e.preventDefault();try{const g=await request('create','POST',{game:$('#game-input').value.trim()});$('#generated-link').textContent=g.link;$('#generated').classList.remove('hidden');$('#game-input').value='';reloadCounts();notify('RG gerado! Grave o link na tag NFC.');}catch(e){notify(e.message,true)}});
$('#copy-link').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('#generated-link').textContent);notify('Link copiado!')}catch{notify('Não foi possível copiar.',true)}});
async function loadSellers(){if(role!=='admin')return;
 const wrap=$('#seller-list');wrap.replaceChildren(node('p','muted','Carregando contas…'));
 try{
  const d=await request('sellers');wrap.replaceChildren();
  if(!d.sellers.length){wrap.append(node('p','muted','Nenhum lojista cadastrado.'));return;}
  for(const seller of d.sellers){
   const entry=node('div','seller-entry');
   const line=node('div','detail-top');const info=node('div');
   info.append(node('strong','',seller.username),node('small','',`Cadastro: ${seller.created_at} UTC`),node('small','',`Cartuchos ativados: ${seller.activations} · Última ativação: ${seller.last_activation||'Nenhuma'}`));
   line.append(info,node('span','pill'+(seller.active?' ok':''),seller.active?'Ativo':'Bloqueado'));entry.append(line);
   const actions=node('div','seller-actions');
   const toggle=node('button',seller.active?'danger':'',''+(seller.active?'Bloquear conta':'Reativar conta'));
   toggle.type='button';toggle.addEventListener('click',async()=>{
    if(!confirm(`${seller.active?'Bloquear':'Reativar'} o acesso do lojista ${seller.username}?`))return;
    toggle.disabled=true;try{await request('sellers/status','POST',{id:seller.id,active:!seller.active});notify('Situação da conta atualizada.');await loadSellers();await loadHistoryIfVisible();}catch(e){notify(e.message,true);toggle.disabled=false;}
   });
   const reset=node('button','','Redefinir senha');reset.type='button';
   const resetBox=node('div','seller-reset hidden');
   const password=document.createElement('input');password.type='password';password.autocomplete='new-password';password.minLength=12;password.maxLength=128;password.placeholder='Nova senha (mínimo 12 caracteres)';password.setAttribute('aria-label','Nova senha de '+seller.username);
   const confirmReset=node('button','','Salvar nova senha');confirmReset.type='button';
   const cancelReset=node('button','','Cancelar');cancelReset.type='button';
   reset.addEventListener('click',()=>{resetBox.classList.remove('hidden');password.focus();});
   cancelReset.addEventListener('click',()=>{password.value='';resetBox.classList.add('hidden');});
   confirmReset.addEventListener('click',async()=>{
    if(password.value.length<12||password.value.length>128){notify('Senha deve ter de 12 a 128 caracteres.',true);return;}
    if(!confirm(`Confirmar redefinição da senha de ${seller.username}?`))return;
    confirmReset.disabled=true;try{await request('sellers/password','POST',{id:seller.id,password:password.value});password.value='';resetBox.classList.add('hidden');notify('Senha redefinida. Informe-a ao lojista por um canal seguro.');}catch(e){notify(e.message,true)}finally{confirmReset.disabled=false;}
   });
   resetBox.append(password,confirmReset,cancelReset);
   actions.append(toggle,reset);entry.append(resetBox);
entry.append(actions);wrap.append(entry);
  }
 }catch(e){wrap.replaceChildren();notify(e.message,true);}
}
async function loadHistoryIfVisible(){if(!$('#history-panel').classList.contains('hidden'))await loadHistory();}
$('#refresh-sellers').addEventListener('click',loadSellers);
$('#seller-form').addEventListener('submit',async e=>{e.preventDefault();try{await request('sellers','POST',{username:$('#seller-name').value.trim(),password:$('#seller-pass').value});$('#seller-form').reset();loadSellers();notify('Lojista criado!')}catch(e){notify(e.message,true)}});
$('#revoke-form').addEventListener('submit',async e=>{e.preventDefault();const id=$('#revoke-id').value.trim().toUpperCase();if(!confirm('Revogar acesso deste cartucho?'))return;try{await request('revoke','POST',{id});$('#revoke-form').reset();reloadCounts();notify('Cartucho bloqueado.')}catch(e){notify(e.message,true)}});
try{const me=await request('me');signedIn(me)}catch{signedOut()}
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
