import { db } from './vtm_db.js';
/**
 * funnel.js · Mulai · Funnel Sieve (admin)
 * tables: candidate_stages (Hiring), dhh_sales (DHH sales), vendors (Vendor selection),
 * shiftout_reasons (sift reasons, all three), mulai_applications (application details and CV)
 */
(function(){
var CLASS5=[{key:'plan',label:'Plan'},{key:'execute',label:'Execute'},{key:'cost',label:'Cost'},
  {key:'quality',label:'Quality',subs:[{key:'maturity',label:'Maturity of the solution for our stack'},{key:'complexity',label:'Complexity relative to the problem'},{key:'effectiveness',label:'Effectiveness at solving it'}]},
  {key:'time',label:'Time'}];
var FUNNELS={
 hiring:{id:'hiring',tab:'Hiring',table:'candidate_stages',v2:true,who:'candidate',whoP:'candidates',scoreFrom:2,scoreStage:3,bar:3.5,starter:'Mulai internship hiring: engineering graduates 2024 to 2026 in Coimbatore.',
  poolLabel:'People reached',dec:['Candidate','Mulai.ch (Company)'],
  stages:[
   {name:'Reach',cap:'Attract',note:'Attract as many people as possible in the target audience: engineering graduates (2024 to 2026) in Coimbatore, ideally with an affinity to tech. Channels include social media and LinkedIn.'},
   {name:'Application',cap:'Application form',mand:true,note:'Application with location, gig interest, qualification and CV.'},
   {name:'Intro Presentation',cap:'Optional, not a filter',step:true,mand:false,note:'Intro session for applicants. We record who showed up, but attending is not a filter: people who skipped it can still join the screening gig by raising a hand, so drag them straight past this stage.'},
   {name:'Screening gig',cap:'Class 5 scored',mand:false,ev:true,sig:true,note:'The candidate picks one of three gigs. We read which gig they chose, the questions they raised, their ambition and how they communicate, then score Plan, Execute, Cost, Quality and Time. Quality covers maturity of the solution for our stack, complexity relative to the problem, and effectiveness at solving it.'},
   {name:'Field Gig',cap:'Tailored problem, in the field',mand:true,ev:true,note:'A problem built around the candidate’s strengths and the specific skills still to test, done in the field.'},
   {name:'Desk Gig',cap:'Tailored problem, at the desk',mand:true,ev:true,note:'A problem built around the candidate’s strengths and the specific skills still to test, done at the desk.'},
   {name:'Reverse interview',cap:'They evaluate us',mand:true,note:'The candidate interviews us. We weigh their questions, priorities and fit with how we work.'},
   {name:'Onboarded',cap:'Started',mand:true,note:'Offer accepted and started.'}],
  dims:CLASS5,
  signals:[{key:'gig',label:'Gig picked',type:'text'},{key:'questions',label:'Questions raised',type:'number'},{key:'ambition',label:'Ambition (1 to 5)',type:'rate'},{key:'communication',label:'Communication (1 to 5)',type:'rate'}]},
};
var S={fid:'hiring',sel:1,ents:[],meta:{},filter:'all',stage:'all',q:'',open:null,status:'loading',ro:false,confirmDel:false,reasons:[],lr:{},siftFor:null};
var sb=null,pend={},pend2={},reload=null;
var DEFAULTR=[['Skills mismatch','We decided'],['Task not completed','We decided'],['Communication','We decided'],['Ambition or fit','We decided'],['Stopped responding','They left'],['Withdrew','They left'],['Declined offer','They left'],['Salary','They left']];
var HIREDEF=[['Looking for Permanent Jobs','Candidate'],['Higher Salary','Candidate'],['Experienced Persons','Mulai.ch (Company)'],['Gigs not completed','Mulai.ch (Company)'],['Withdrew','Candidate'],['Declined Offer','Candidate']];
function DEC(fid){return FUNNELS[fid].dec}
function defLR(fid){var o={};DEC(fid).forEach(function(k){o[k]=[]});(fid==='hiring'?HIREDEF:DEFAULTR).forEach(function(g){o[g[1]].push(g[0])});return o}
var $=function(s){return document.querySelector(s)};
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function F(){return FUNNELS[S.fid]}
function ini(n){var p=String(n||'?').trim().split(/\s+/);return ((p[0]||'?')[0]+(p[1]?p[1][0]:'')).toUpperCase()}
function r1(x){return Math.round(x*10)/10}

function comp(e,f){
  var v=f.dims.map(function(d){return +(e.scores&&e.scores[d.key])||0}).filter(function(x){return x>0});
  return {avg:v.length?v.reduce(function(a,b){return a+b},0)/v.length:0,n:v.length};
}
function stats(f){
  var ents=S.ents.filter(function(e){return e.funnel===f.id});
  var n=f.stages.length,pool=ents.length;
  var reached=[],active=[],outs=[],i;
  for(i=0;i<n;i++){
    reached.push(i===0?pool:ents.filter(function(e){return e.stage>=i&&(e.skip||[]).indexOf(i)<0}).length);
    active.push(ents.filter(function(e){return e.stage===i&&!e.out}));
    outs.push(ents.filter(function(e){return e.stage===i&&e.out}));
  }
  return {ents:ents,pool:pool,n:n,reached:reached,active:active,outs:outs};
}
function baseIdx(i){var s=F().stages,p=i-1;while(p>0&&s[p].step)p--;return p}
function conv(st,i){
  var p=baseIdx(i),prev=st.reached[p];
  if(!prev) return null;
  if(!st.reached[i] && !st.outs[p].length) return null;
  return Math.round(100*st.reached[i]/prev);
}

/* ---------- render ---------- */
function renderTabs(){
  $('#tabs').innerHTML=Object.keys(FUNNELS).map(function(k){
    return '<button class="tab" role="tab" data-act="tab" data-id="'+k+'" aria-selected="'+(k===S.fid)+'">'+esc(FUNNELS[k].tab)+'</button>';
  }).join('');
  $('#starter').textContent=F().starter;
  
}
function renderBanner(){
  var b=$('#banner'),t='';
  if(S.status==='loading')t='Connecting to the database...';
  else if(S.status==='local')t='Could not connect, so nothing is saved.';
  else if(S.status==='error')t='The database could not be reached. What you see may be out of date.';
  else if(S.status==='slow')t='The database is slow to answer. What you see may be out of date.';
  b.hidden=!t;b.textContent=t;
}
function renderKpis(st){
  var f=F(),inPlay=st.ents.filter(function(e){return !e.out&&e.stage<f.stages.length-1}).length;
  var sifted=st.ents.filter(function(e){return e.out}).length;
  var mx=0,mi=-1;st.outs.forEach(function(o,i){if(o.length>mx){mx=o.length;mi=i}});
  var sc=st.ents.map(function(e){return comp(e,f)}).filter(function(c){return c.n>0});
  var avg=sc.length?r1(sc.reduce(function(a,c){return a+c.avg},0)/sc.length):null;
  $('#kpis').innerHTML=
   k('In play',inPlay,'of '+st.ents.length+' '+f.whoP+' tracked')+
   k('Sifted out',sifted,sifted?Math.round(100*sifted/st.ents.length)+'% of tracked':'nobody yet')+
   k('Most sifted at',mi>=0?esc(f.stages[mi].name):'None yet',mi>=0?mx+' '+(mx===1?f.who:f.whoP):'')+
   k('Average score',avg==null?'None yet':avg.toFixed(1)+' / 5',sc.length+' scored, bar '+f.bar.toFixed(1));
  function k(l,v,s){return '<div class="kpi"><span class="l">'+l+'</span><span class="v">'+v+'</span><span class="s">'+s+'</span></div>'}
}
function renderSieve(st){
  var f=F(),n=st.n,mx=Math.max(1,Math.max.apply(null,st.reached));
  function w(i){var b=i;while(b>1&&f.stages[b].step)b--;return 30+70*Math.sqrt(Math.max(0,st.reached[b])/mx)}
  var h='';
  for(var i=f.v2?1:0;i<n;i++){
    var wi=w(i),wn=i<n-1?w(i+1):wi*.82;
    var clip='polygon('+(50-wi/2)+'% 0,'+(50+wi/2)+'% 0,'+(50+wn/2)+'% 100%,'+(50-wn/2)+'% 100%)';
    var mid='';
    if(i===0){
      mid='<div class="pool">'+esc(f.poolLabel)+': <b>'+st.pool+'</b></div>';
    }else{
      var pad='padding-inline:calc('+((100-wi)/2)+'% + 6px)';
      mid='<div class="dots" style="'+pad+'">'+st.active[i].map(dot).join('')+'</div>';
      if(st.outs[i].length)mid+='<div class="fall" style="'+pad+'">'+st.outs[i].map(function(e){return dot(e)}).join('')+'</div>';
    }
    var right,c=i>0?conv(st,i):null;
    if(i===0){right='<b>'+st.pool+'</b><small>tracked</small>'}
    else if(f.v2&&i===1)right='<b>'+st.reached[1]+'</b><small>applied</small>';
    else right='<b>'+st.reached[i]+'</b><small>'+(c==null?'none yet':c+'% '+(f.stages[i].step?'attended':'pass'))+'</small>';
    h+='<div class="row'+(i===S.sel?' sel':'')+'" data-act="stage" data-i="'+i+'" tabindex="0" role="button" aria-label="'+esc(f.stages[i].name)+', '+st.reached[i]+' reached">'+
      '<div class="rl"><span class="rn">'+esc(f.stages[i].name)+'</span><span class="rc">'+esc(f.stages[i].cap)+'</span></div>'+
      '<div class="rm"><div class="band'+(f.stages[i].step?' step':'')+'" style="--bc:var(--b'+Math.min(i,6)+');clip-path:'+clip+'"></div>'+mid+'</div>'+
      '<div class="rr">'+right+'</div></div>';
  }
  $('#sieve').innerHTML=h;
  function dot(e){
    var c=comp(e,f),tip=e.name+(c.n?' · '+c.avg.toFixed(1)+' / 5':'')+(e.out?' · sifted out':'');
    var sk=(e.skip||[]).map(function(x){return f.stages[x]&&f.stages[x].name}).filter(Boolean);
    if(sk.length)tip+=' (skipped '+sk.join(', ')+')';
    return '<button class="dot'+(sk.length?' sk':'')+'" data-act="open" data-id="'+esc(e.id)+'" data-tip="'+esc(tip)+'" aria-label="'+esc(e.name)+'">'+esc(ini(e.name))+'</button>';
  }
}
function renderStage(st){
  var f=F(),i=S.sel,s=f.stages[i],c=i>0?conv(st,i):null;
  var inn=st.active[i].length,out=st.outs[i].length;
  $('#stage-card').innerHTML='<div class="stage-h"><h2>'+esc(s.name)+'</h2><span class="chip">Stage '+(f.v2?i:i+1)+' of '+(f.v2?st.n-1:st.n)+(s.mand==null?'':' · '+(s.mand?'Mandatory':'Optional'))+'</span></div>'+
    '<p class="stage-note">'+esc(s.note)+'</p>'+
    '<div class="nums"><div><b>'+inn+'</b><span>in play here</span></div><div><b>'+out+'</b><span>sifted out here</span></div><div><b>'+(i===0?'—':(c==null?'—':c+'%'))+'</b><span>'+(s.step?'attended':'pass from prior')+'</span></div></div>';
}
function renderScore(st){
  var f=F(),sc=st.ents.filter(function(e){return comp(e,f).n>0});
  var h='<div class="ch"><h2>Cohort scorecard</h2><span class="chip">0 to 5</span></div>';
  if(!sc.length){
    $('#score-card').innerHTML=h+'<p class="empty">No scores yet. Open a '+esc(f.who)+' and rate '+f.dims.map(function(d){return d.label}).join(', ')+'. The average and every individual score appear here.</p>';
    return;
  }
  h+='<div>';
  f.dims.forEach(function(d){
    var vals=sc.map(function(e){return {e:e,v:+(e.scores&&e.scores[d.key])||0}}).filter(function(x){return x.v>0});
    var avg=vals.length?vals.reduce(function(a,x){return a+x.v},0)/vals.length:0;
    h+='<div class="strip"><span class="nm">'+esc(d.label)+'</span><div class="track" role="img" aria-label="'+esc(d.label)+' average '+avg.toFixed(1)+'">'+
      '<span class="bar" style="width:'+(avg/5*100)+'%"></span>'+
      vals.map(function(x){return '<button class="pt" data-act="open" data-id="'+esc(x.e.id)+'" style="left:'+(x.v/5*100)+'%" data-tip="'+esc(x.e.name+' · '+x.v)+'" aria-label="'+esc(x.e.name+' '+x.v)+'"></button>'}).join('')+
      '</div><span class="avg">'+(vals.length?avg.toFixed(1):'—')+'</span></div>';
  });
  h+='<div class="axis"><span></span><div class="ticks"><span>0</span><span>1</span><span>2</span><span>3</span><span>4</span><span>5</span></div><span></span></div></div>';
  h+='<p class="bar-note">Dots are individual scores, the line is the cohort average. The bar to pass is '+f.bar.toFixed(1)+' overall.</p>';
  $('#score-card').innerHTML=h;
}
function renderStageSelect(){
  var f=F(),sel=$('#sf'),v=S.stage;
  sel.innerHTML='<option value="all">All stages</option>'+f.stages.map(function(s,i){return i>0?'<option value="'+i+'">'+esc(s.name)+'</option>':''}).join('');
  sel.value=v;
}
function renderTable(st){
  var f=F(),q=S.q.toLowerCase();
  var rows=st.ents.filter(function(e){
    if(S.filter==='in'&&e.out)return false;
    if(S.filter==='out'&&!e.out)return false;
    if(S.stage!=='all'&&e.stage!==+S.stage)return false;
    if(q&&String(e.name).toLowerCase().indexOf(q)<0)return false;
    return true;
  }).sort(function(a,b){return (b.stage-a.stage)||(comp(b,f).avg-comp(a,f).avg)||String(a.name).localeCompare(String(b.name))});
  if(!rows.length){
    $('#tbody').innerHTML='<tr><td colspan="4" class="empty" style="cursor:default">'+(st.ents.length?'Nobody matches these filters.':'No '+esc(f.whoP)+' yet. Type a name above and press Add to place the first one at '+esc(f.stages[1].name)+'.')+'</td></tr>';
    return;
  }
  $('#tbody').innerHTML=rows.map(function(e){
    var c=comp(e,f),last=e.stage===f.stages.length-1;
    var pill=e.out?'<span class="pill out">✕ Sifted out</span>':(last?'<span class="pill done">✓ '+esc(f.stages[e.stage].name)+'</span>':'<span class="pill in">● In play</span>');
    return '<tr data-act="open" data-id="'+esc(e.id)+'" tabindex="0"><td class="n">'+esc(e.name)+'</td><td>'+esc(f.stages[e.stage].name)+'</td>'+
      '<td>'+(c.n?'<div class="sc"><span class="t"><i style="width:'+(c.avg/5*100)+'%"></i></span>'+c.avg.toFixed(1)+(c.n<f.dims.length?' <small style="color:var(--ink2)">('+c.n+'/'+f.dims.length+')</small>':'')+'</div>':'<span style="color:var(--ink2)">Not scored</span>')+'</td>'+
      '<td>'+pill+'</td></tr>';
  }).join('');
}
function renderLoss(st){
  var f=F(),when=function(e){return String((e.cur&&e.cur.decided_at)||e.updatedAt||'')};
  var lost=st.ents.filter(function(e){return e.out}).sort(function(a,b){return when(b).localeCompare(when(a))});
  $('#llc').textContent=lost.length+' sifted out';
  $('#lbody').innerHTML=lost.length?lost.map(function(e){var ls=e.lossStage!=null?e.lossStage:e.stage;return '<tr data-act="open" data-id="'+esc(e.id)+'" tabindex="0"><td class="n">'+esc(e.name)+'</td><td>'+esc(f.stages[ls]?f.stages[ls].name:'')+'</td><td>'+esc(e.lossReason||'No reason recorded')+(e.lossNote?' · '+esc(e.lossNote):'')+'</td><td>'+esc(when(e).slice(0,10))+'</td><td><button class="btn ghost" data-act="restore" data-id="'+esc(e.id)+'"'+(S.ro?' disabled':'')+'>Restore</button></td></tr>'}).join(''):'<tr><td colspan="5" class="empty" style="cursor:default">Nobody sifted out yet.</td></tr>';
  
}
function render(){
  var st=stats(F());
  renderBanner();renderKpis(st);renderSieve(st);renderStage(st);renderScore(st);renderTable(st);renderLoss(st);
  $('#addb').disabled=S.ro;$('#addn').disabled=S.ro;
}

/* ---------- drawer ---------- */
function seg(cur,attrs,dis){
  var h='<div class="segs">';
  for(var v=0;v<=5;v++)h+='<button class="seg" '+attrs+' data-v="'+v+'" aria-pressed="'+(cur===v)+'"'+(dis?' disabled':'')+'>'+(v===0?'–':v)+'</button>';
  return h+'</div>';
}
function evDone(r,f){return f.dims.every(function(dm){return (+(r&&r.scores&&r.scores[dm.key])||0)>0})}
function procHtml(e,f,ro){
  var s=f.stages[e.stage],c=e.cur||{},d=c.decision,nx=f.stages[e.stage+1];
  if(!nx)return '<div class="sec"><div class="meta">Onboarded. The record is saved.</div></div>';
  var h='<div class="sec"><h3>Process 1 · '+esc(s.name)+'</h3><div class="meta">'+(s.mand?'Mandatory':'Optional')+' stage · '+(d==='continue'?'continued':'waiting for a decision')+'</div>';
  if(S.siftFor===e.id){
    return h+''+siftFields(e.funnel)+'<div class="acts"><button class="btn danger" data-act="siftok">Confirm sift out</button><button class="btn ghost" data-act="siftno">Cancel</button></div></div>';
  }
  var blockEv=d==='continue'&&s.ev&&!evDone(c,f);
  h+='<div class="acts">';
  if(d==='pending')h+='<button class="btn" data-act="cont"'+(ro?' disabled':'')+'>Continue</button>';
  if(d==='continue'||!s.mand)h+='<button class="btn ghost" data-act="adv"'+(ro||blockEv?' disabled':'')+'>'+(d==='pending'?'Skip to ':'Move to ')+esc(nx.name)+'</button>';
  h+='<button class="btn danger" data-act="sift"'+(ro?' disabled':'')+'>Sift out</button></div>';
  if(blockEv)h+='<div class="meta">Rate all five measures below to unlock the move.</div>';
  else if(d==='pending'&&s.mand)h+='<div class="meta">Mark Continue to move on. Sifting out needs a reason.</div>';
  else if(d==='pending')h+='<div class="meta">Optional: mark Continue if they took part, or move on and this stage is recorded as skipped.</div>';
  return h+'</div>';
}
function journeyHtml(e,f){
  var rows=e.rows||[],atts=[];
  rows.forEach(function(r){if(atts.indexOf(r.attempt)<0)atts.push(r.attempt)});
  atts.sort(function(a,b){return b-a});
  var h='<div class="sec"><h3>Journey</h3>';
  atts.forEach(function(a,ix){
    var rs=rows.filter(function(r){return r.attempt===a}),body='';
    for(var k=1;k<f.stages.length;k++){
      var st=f.stages[k],r=rs.filter(function(x){return x.stage===k})[0],p1,p2='',cls='';
      if(!r){p1='Not reached';cls=' off'}
      else{
        var dt=r.decided_at?' · '+esc(String(r.decided_at).slice(0,10)):'';
        p1=r.decision==='continue'?(st.name==='Onboarded'?'✓ Onboarded':'✓ Continued')+dt:r.decision==='skipped'?'⤼ Skipped':r.decision==='drop'?'✕ Dropped · '+esc(r.reason||'no reason')+dt:'● Pending';
        if(st.ev&&r.decision!=='skipped'){
          if(evDone(r,f))p2='Process 2 · Evaluated '+esc(r.overall)+' / 5 ('+f.dims.map(function(d){return esc(d.label)+' '+esc((r.scores||{})[d.key]||'–')}).join(' · ')+')';
          else if(r.decision==='continue')p2='Process 2 · Evaluation pending';
        }
      }
      body+='<div class="jr'+cls+'"><span>'+esc(st.name)+(st.mand?'':' <small>optional</small>')+'</span><b>'+p1+'</b>'+(p2?'<span class="p2">'+p2+'</span>':'')+'</div>';
    }
    var dr=rs.filter(function(r){return r.decision==='drop'})[0];
    if(ix===0)h+=(atts.length>1?'<div class="meta">Attempt '+a+' (current)</div>':'')+body;
    else h+='<details><summary>Attempt '+a+(dr?' · sifted out at '+esc(f.stages[dr.stage].name):'')+'</summary>'+body+'</details>';
  });
  return h+'</div>';
}
function renderDrawer(){
  var d=$('#drawer'),e=S.ents.find(function(x){return x.id===S.open});
  if(!e){d.hidden=true;return}
  var f=FUNNELS[e.funnel]||F(),v2=!!f.v2,s=f.stages[e.stage],cur=e.cur,last=e.stage===f.stages.length-1,ro=S.ro;
  var sc=v2?((cur&&cur.scores)||{}):(e.scores||{}),sg=v2?((cur&&cur.signals)||{}):(e.signals||{}),c=comp({scores:sc},f);
  var pill=e.out?'<span class="pill out">✕ Sifted out at '+esc(f.stages[e.stage].name)+'</span>':(last?'<span class="pill done">✓ '+esc(f.stages[e.stage].name)+'</span>':'<span class="pill in">● In play at '+esc(f.stages[e.stage].name)+'</span>');
  var h='<div class="dh"><div><h2>'+esc(e.name)+'</h2><div style="margin-top:6px">'+pill+'</div></div><button class="x" data-act="close" aria-label="Close">✕</button></div>';
  if(e.out){
    h+='<div class="meta">Sifted out at '+esc(f.stages[e.lossStage!=null?e.lossStage:e.stage].name)+'. Reason: '+esc(e.lossReason||'none recorded')+(e.lossNote?'. '+esc(e.lossNote):'')+(v2?'. Restore starts a new attempt at Application.':'')+'</div>';
    h+='<div class="acts"><button class="btn" data-act="reinstate"'+(ro?' disabled':'')+'>'+(v2?'Restore':'Reinstate')+'</button></div>';
  }else if(v2){
    h+=procHtml(e,f,ro);
  }else if(S.siftFor===e.id){
    h+='<div class="sec"><h3>Sift out at '+esc(f.stages[e.stage].name)+'</h3>'+siftFields(e.funnel)+'<label class="fld">Note (optional)<textarea id="snote"></textarea></label><div class="acts"><button class="btn danger" data-act="siftok">Confirm sift out</button><button class="btn ghost" data-act="siftno">Cancel</button></div></div>';
  }else if(!last){
    h+='<div class="acts"><button class="btn danger" data-act="sift"'+(ro?' disabled':'')+'>Sift out</button></div>';
  }
  if(v2)h+=journeyHtml(e,f);

  var ap=e.app;
  if(ap){h+='<div class="sec"><h3>Application</h3>'+
    '<div class="kv"><span>Email</span><b>'+esc(ap.email)+'</b></div>'+
    '<div class="kv"><span>Location</span><b>'+esc(ap.location_label||(ap.latitude!=null?(+ap.latitude).toFixed(3)+', '+(+ap.longitude).toFixed(3):'—'))+'</b></div>'+
    '<div class="kv"><span>Distance to office</span><b>'+(ap.distance_km!=null?esc((+ap.distance_km).toFixed(1))+' km':'—')+'</b></div>'+
    '<div class="kv"><span>Office 3 days a week</span><b>'+(ap.office_3days===true?'Yes':ap.office_3days===false?'No':'—')+'</b></div>'+
    '<div class="kv"><span>Open to gig model</span><b>'+esc(ap.gig)+'</b></div>'+
    '<div class="kv"><span>Qualification</span><b>'+esc(ap.qualification)+'</b></div>'+
    '<div class="acts" style="margin-top:6px"><button class="btn" data-act="cv" data-path="'+esc(ap.cv_path)+'">Open CV</button></div>'+
    '<div class="meta">'+esc(ap.cv_path)+'</div></div>'}
  var showSc=v2?!!(s&&s.ev&&!e.out):(f.scoreStage==null||e.stage>=f.scoreStage);
  var sdis=ro||(v2&&(!cur||cur.decision!=='continue'));
  if(showSc){
  h+='<div class="sec"><h3>'+(v2?'Gig evaluation · '+esc(s.name):'Scorecard')+'</h3>';
  f.dims.forEach(function(dm){
    var cv=+sc[dm.key]||0;
    if(dm.subs){
      h+='<div class="dim"><div class="lb"><span>'+esc(dm.label)+'</span><em>'+(cv?'average '+cv.toFixed(1):'not scored')+'</em></div><div class="subs">';
      dm.subs.forEach(function(sb){
        var k=dm.key+'_'+sb.key,sv=+sc[k]||0;
        h+='<div class="dim"><div class="lb"><span style="font-weight:400">'+esc(sb.label)+'</span></div>'+seg(sv,'data-act="score" data-key="'+k+'" data-dim="'+dm.key+'"',sdis)+'</div>';
      });
      h+='</div></div>';
    }else h+='<div class="dim"><div class="lb"><span>'+esc(dm.label)+'</span></div>'+seg(cv,'data-act="score" data-key="'+dm.key+'"',sdis)+'</div>';
  });
  h+='<div class="meta">Overall '+(c.n?c.avg.toFixed(1)+' / 5 across '+c.n+' of '+f.dims.length+' measures':'not scored yet')+(c.n&&c.avg>=f.bar?'. Meets the bar of '+f.bar.toFixed(1)+'.':'.')+'</div>';
  if(v2&&sdis&&!ro)h+='<div class="meta">Mark Continue above to unlock the evaluation.</div>';
  h+='</div>';
  if(!v2||s.sig){
  h+='<div class="sec"><h3>Signals</h3>';
  f.signals.forEach(function(sgd){
    var v=sg[sgd.key];
    if(sgd.type==='rate'){h+='<div class="dim"><div class="lb"><span>'+esc(sgd.label)+'</span></div>'+seg(+v||0,'data-act="signal" data-key="'+sgd.key+'"',ro)+'</div>'}
    else h+='<label class="fld">'+esc(sgd.label)+'<input data-sig="'+sgd.key+'" type="'+(sgd.type==='number'?'number':'text')+'" value="'+esc(v==null?'':v)+'"'+(ro?' disabled':'')+'></label>';
  });
  h+='</div>';
  }
  }
  var nt=v2?((cur&&cur.note)||''):(e.note||'');
  h+='<div class="sec"><h3>Notes</h3><label class="fld"><span class="meta">Observations from the gigs and sessions'+(v2?' (for the current stage)':'')+'</span><textarea id="dnote"'+(ro?' disabled':'')+'>'+esc(nt)+'</textarea></label></div>';
  h+='<div class="sec"><div class="meta">'+(e.qualification?'Qualification: '+esc(e.qualification)+'. ':'')+(e.appliedAt?'Applied '+esc(String(e.appliedAt).slice(0,10))+'. ':'')+'</div>';
  h+=S.confirmDel?'<div class="acts"><button class="btn danger" data-act="del2">Yes, remove from tracker</button><button class="btn ghost" data-act="del0">Keep</button></div>':'<div class="acts"><button class="btn ghost" data-act="del1"'+(ro?' disabled':'')+'>Remove from tracker</button></div>';
  h+='</div>';
  d.innerHTML=h;d.hidden=false;
}

/* ---------- data ---------- */
function toast(t){var el=$('#toast');el.textContent=t;el.hidden=false;clearTimeout(toast.t);toast.t=setTimeout(function(){el.hidden=true},3500)}
function merge(a,b){for(var k in b){if(b[k]&&typeof b[k]==='object'&&!Array.isArray(b[k])){a[k]=merge(a[k]&&typeof a[k]==='object'?a[k]:{},b[k])}else a[k]=b[k]}return a}
function dec(e,f){return e.out?'Loss':(e.stage===f.stages.length-1?'Win':'In play')}
function fromRow(r,fid){var sc=r.scores||{},sg={},k;for(k in sc){if(k.indexOf('sig_')===0)sg[k.slice(4)]=sc[k]}var h=Array.isArray(r.history)?r.history:[];return {id:r.id,funnel:r.funnel||fid||'hiring',name:r.name,stage:typeof r.stage==='number'?r.stage:1,out:r.decision==='Loss',lossStage:r.loss_stage,lossReason:r.loss_reason,lossNote:r.loss_note,applicantId:r.applicant_id,skip:r.skip||[],scores:sc,signals:sg,note:r.note||'',history:h,appliedAt:h[0]&&h[0].at,updatedAt:r.updated_at}}
function packScores(e){var o={},k;for(k in (e.scores||{})){if(k.indexOf('sig_')!==0)o[k]=e.scores[k]}for(k in (e.signals||{})){var v=e.signals[k];if(v!==null&&v!==undefined&&v!=='')o['sig_'+k]=v}return o}
var COL={stage:'stage',skip:'skip',note:'note',history:'history',lossStage:'loss_stage',lossReason:'loss_reason',lossNote:'loss_note'};
function fail(m){return function(r){if(r&&r.error)toast(m)}}
/* Hiring (v2): one row per candidate per stage in candidate_stages, grouped into one entity per candidate */
function mkEnt(rows){
  rows.sort(function(a,b){return (a.attempt-b.attempt)||(a.stage-b.stage)});
  var cur=rows[rows.length-1],mine=rows.filter(function(r){return r.attempt===cur.attempt}),scr={};
  mine.forEach(function(r){if(r.scores&&Object.keys(r.scores).length)scr=r.scores});
  return {id:cur.candidate_id,funnel:'hiring',name:cur.name,email:cur.email,stage:cur.stage,out:cur.decision==='drop',
    lossStage:cur.decision==='drop'?cur.stage:null,lossReason:cur.reason,lossNote:'',applicantId:cur.applicant_id,
    skip:mine.filter(function(r){return r.decision==='skipped'}).map(function(r){return r.stage}),
    scores:scr,signals:{},note:cur.note||'',history:[],appliedAt:rows[0].entered_at,updatedAt:cur.updated_at,
    rows:rows,cur:cur,attempt:cur.attempt};
}
function entsFromCS(data){
  var g={};(data||[]).forEach(function(r){(g[r.candidate_id]=g[r.candidate_id]||[]).push(r)});
  return Object.keys(g).map(function(k){return mkEnt(g[k])});
}
function saveRow(e,cols,delay){
  var r=e.cur;if(!r)return;
  if(!sb){toast('The database is not connected.');return}
  Object.keys(cols).forEach(function(k){r[k]=cols[k]});
  Object.assign(e,mkEnt(e.rows));
  var p=pend2[r.id]||(pend2[r.id]={c:{},t:null});
  Object.keys(cols).forEach(function(k){if(k!=='decided_at')p.c[k]=cols[k]});
  clearTimeout(p.t);
  p.t=setTimeout(function(){
    var c=p.c;p.c={};
    sb.from('candidate_stages').update(c).eq('id',r.id).then(function(x){
      if(x.error){toast(x.error.message||'Could not save that change.');if(reload)reload().then(function(){if(S.open)renderDrawer()})}
    });
  },delay==null?150:delay);
}
function rld(){return reload?reload().then(function(){if(S.open)renderDrawer()}):Promise.resolve()}
function flushRow(e){
  var r=e.cur,p=r&&pend2[r.id];
  if(!p||!Object.keys(p.c).length)return Promise.resolve({});
  clearTimeout(p.t);var c=p.c;p.c={};
  return Promise.resolve(sb.from('candidate_stages').update(c).eq('id',r.id));
}
function advance(e,t){
  if(!sb){toast('The database is not connected.');return}
  flushRow(e).then(function(x){
    if(x&&x.error){toast(x.error.message||'Could not save that change.');return}
    return sb.rpc('advance_candidate',{p_candidate:e.id,p_to:t}).then(function(r){
      if(r.error){toast(r.error.message||'Could not move that candidate.');return}
      toast(e.name+' moved to '+FUNNELS[e.funnel].stages[t].name);rld();
    });
  });
}
function restoreEnt(e){
  if(!FUNNELS[e.funnel].v2){reinstate(e);render();if(S.open)renderDrawer();return}
  if(!sb){toast('The database is not connected.');return}
  sb.rpc('restore_candidate',{p_candidate:e.id}).then(function(r){
    if(r.error){toast(r.error.message||'Could not restore.');return}
    toast(e.name+' restored to Application');rld();
  });
}
function patch(id,obj,delay){
  obj.updatedAt=new Date().toISOString();
  var e=S.ents.find(function(x){return x.id===id});if(!e||FUNNELS[e.funnel].v2)return;
  merge(e,obj);
  if(!sb)return;
  var p=pend[id]||(pend[id]={keys:{},t:null,chain:Promise.resolve()});
  Object.keys(obj).forEach(function(k){p.keys[k]=1});
  clearTimeout(p.t);
  p.t=setTimeout(function(){
    var keys=p.keys;p.keys={};
    var row={decision:dec(e,FUNNELS[e.funnel]||F()),updated_at:obj.updatedAt};
    Object.keys(keys).forEach(function(k){if(k==='scores'||k==='signals')row.scores=packScores(e);else if(COL[k])row[COL[k]]=e[k]});
    p.chain=p.chain.then(function(){return sb.from(FUNNELS[e.funnel].table).update(row).eq('id',id)}).then(fail('Could not save that change. Check your connection and try again.')).catch(function(){toast('Could not save that change.')});
  },delay==null?150:delay);
}
function logEv(e,ev,from,to,reason,note){
  if(FUNNELS[e.funnel].v2)return;
  var h=(e.history||[]).concat([{ev:ev,from:from,to:to,reason:reason||null,note:note||null,at:new Date().toISOString()}]);
  patch(e.id,{history:h},0);
}
function doSift(e,reason,note){
  var from=e.stage;
  patch(e.id,{out:true,lossStage:from,lossReason:reason,lossNote:note||''},0);
  logEv(e,'Sifted out',from,from,reason,note);
  toast(e.name+' sifted out');
}
function reinstate(e){
  var from=e.stage;
  patch(e.id,{out:false,lossStage:null,lossReason:null,lossNote:null},0);
  logEv(e,'Reinstated',from,from,null,null);
}
function addEntity(name){
  var fid=S.fid;
  if(FUNNELS[fid].v2){
    if(!sb){toast('The database is not connected.');return}
    sb.rpc('add_candidate',{p_name:name}).then(function(r){if(r.error){toast(r.error.message||'Could not add.');return}rld()});return;
  }
  var h0=[{ev:'Added',from:null,to:1,reason:null,note:null,at:new Date().toISOString()}];
  if(!sb){S.ents.push({id:'l'+Date.now(),funnel:fid,name:name,stage:1,out:false,skip:[],scores:{},signals:{},note:'',history:h0,appliedAt:h0[0].at,updatedAt:h0[0].at});render();return}
  var nr={name:name,stage:1,decision:'In play',history:h0};if(FUNNELS[fid].table==='candidates')nr.funnel=fid;
  sb.from(FUNNELS[fid].table).insert(nr).select().single().then(function(r){
    if(r.error||!r.data){toast('Could not add. Check your connection and try again.');return}
    var e=fromRow(r.data,fid);
    if(!S.ents.some(function(x){return x.id===e.id}))S.ents.push(e);
    render();
  });
}
function tbl(id){var e=S.ents.find(function(x){return x.id===id});return FUNNELS[(e&&e.funnel)||'hiring'].table}
function removeEntity(id){
  var ev2=S.ents.find(function(x){return x.id===id});
  if(ev2&&FUNNELS[ev2.funnel].v2){
    if(!sb){toast('The database is not connected.');return}
    sb.rpc('remove_candidate',{p_candidate:id}).then(function(r){if(r.error){toast('Could not remove.');return}S.ents=S.ents.filter(function(x){return x.id!==id});render()});return;
  }
  if(!sb){S.ents=S.ents.filter(function(x){return x.id!==id});render();return}
  sb.from(tbl(id)).delete().eq('id',id).then(function(r){
    if(r.error){toast('Could not remove.');return}
    S.ents=S.ents.filter(function(x){return x.id!==id});render();
  });
}
var isOth=function(r){return /^others?$/i.test(String(r||'').trim())};
/* every reason for the funnel, whatever its decision, A to Z. Nothing is hidden by decision. */
function allReasons(fid){
  var l=RL(fid),seen={},out=[];
  DEC(fid).forEach(function(g){l[g].forEach(function(r){var k=String(r).toLowerCase();if(!seen[k]&&!isOth(r)){seen[k]=1;out.push(r)}})});
  out.sort(function(a,b){return a.localeCompare(b)});
  return out;
}
function reasonOpts(list){return '<option value="">Choose a reason</option>'+list.map(function(r){return '<option value="'+esc(r)+'">'+esc(r)+'</option>'}).join('')}
function siftFields(fid){return '<label class="fld">Reason (required, free text)<input id="sreason" type="text" maxlength="200" placeholder="Why is this person leaving the funnel?"></label>'}
function RL(fid){var l=S.lr[fid]||{},o={};DEC(fid).forEach(function(g){o[g]=l[g]||[]});return o}
function addReason(txt,grp){
  var fid=S.fid,l=RL(fid),all=[].concat.apply([],DEC(fid).map(function(g){return l[g]}));
  if(isOth(txt)){toast('Others is not used.');return}
  if(all.some(function(r){return r.toLowerCase()===txt.toLowerCase()})){toast('That reason already exists.');return}
  l[grp].push(txt);S.lr[fid]=l;render();
  if(sb)sb.from('shiftout_reasons').insert({funnel:fid,reason:txt,decision:grp}).then(fail('Could not save the reason.'));
}
function removeReason(grp,i){var fid=S.fid,l=RL(fid),gone=l[grp].splice(i,1)[0];S.lr[fid]=l;render();
  if(sb)sb.from('shiftout_reasons').delete().eq('funnel',fid).eq('reason',gone).then(fail('Could not remove the reason.'))}


/* ---------- events ---------- */
document.addEventListener('click',function(ev){
  var t=ev.target.closest('[data-act]');if(!t)return;
  var a=t.dataset.act,id=t.dataset.id;
  if(a==='tab'){S.fid=id;S.sel=1;S.stage='all';S.open=null;S.confirmDel=false;renderTabs();renderStageSelect();$('#drawer').hidden=true;render();return}
  if(a==='stage'){if(justDrag||ev.target.closest('input,label'))return;S.sel=+t.dataset.i;render();return}
  if(a==='open'){ev.stopPropagation();if(justDrag)return;S.open=id;S.confirmDel=false;S.siftFor=null;renderDrawer();return}
  if(a==='close'){S.open=null;$('#drawer').hidden=true;return}
  if(a==='cv'){db.storage.from('mulai-cvs').createSignedUrl(t.dataset.path,300).then(function(r){if(r.error)toast('Could not open the CV.');else window.open(r.data.signedUrl,'_blank','noopener')});return}
  if(a==='restore'){var re=S.ents.find(function(x){return x.id===id});if(re)restoreEnt(re);return}
  var e=S.ents.find(function(x){return x.id===S.open});if(!e)return;
  var f=FUNNELS[e.funnel]||F();
  if(a==='sift'){S.siftFor=e.id}
  else if(a==='siftno'){S.siftFor=null}
  else if(a==='siftok'){var rs=$('#sreason').value.trim();if(!rs){toast('Choose a reason first.');return}
    if(f.v2){saveRow(e,{decision:'drop',reason:rs,decided_at:new Date().toISOString()},0);toast(e.name+' sifted out')}else doSift(e,rs,$('#snote').value.trim());S.siftFor=null}
  else if(a==='reinstate'){restoreEnt(e);return}
  else if(a==='cont'){saveRow(e,{decision:'continue',decided_at:new Date().toISOString()},0)}
  else if(a==='adv'){advance(e,e.stage+1);return}
  else if(a==='score'){
    var v=+t.dataset.v,o={scores:{}};o.scores[t.dataset.key]=v;
    if(t.dataset.dim){
      var dm=f.dims.filter(function(x){return x.key===t.dataset.dim})[0];
      var tmp=merge(JSON.parse(JSON.stringify(f.v2?(e.cur.scores||{}):(e.scores||{}))),o.scores);
      var vs=dm.subs.map(function(sb){return +tmp[dm.key+'_'+sb.key]||0}).filter(function(x){return x>0});
      o.scores[dm.key]=vs.length?r1(vs.reduce(function(p,q){return p+q},0)/vs.length):0;
    }
    if(f.v2)saveRow(e,{scores:merge(JSON.parse(JSON.stringify(e.cur.scores||{})),o.scores)},200);else patch(e.id,o,200);
  }
  else if(a==='signal'){
    if(f.v2){var sg2=JSON.parse(JSON.stringify(e.cur.signals||{}));sg2[t.dataset.key]=+t.dataset.v;saveRow(e,{signals:sg2},200)}
    else{var o2={signals:{}};o2.signals[t.dataset.key]=+t.dataset.v;patch(e.id,o2,200)}
  }
  else if(a==='del1'){S.confirmDel=true}
  else if(a==='del0'){S.confirmDel=false}
  else if(a==='del2'){var rid=e.id;S.open=null;S.confirmDel=false;$('#drawer').hidden=true;removeEntity(rid);return}
  else return;
  render();renderDrawer();
});
document.addEventListener('keydown',function(ev){
  if(ev.key==='Escape'&&S.open){S.open=null;$('#drawer').hidden=true}
  if((ev.key==='Enter')&&ev.target.matches('tr[data-act],.row[data-act]'))ev.target.click();
});
$('#drawer').addEventListener('input',function(ev){
  var e=S.ents.find(function(x){return x.id===S.open});if(!e)return;
  var v2=!!(FUNNELS[e.funnel]||F()).v2;
  if(ev.target.id==='dnote'){if(v2)saveRow(e,{note:ev.target.value},600);else patch(e.id,{note:ev.target.value},600)}
  else if(ev.target.dataset.col){var oc={};oc[ev.target.dataset.col]=ev.target.value;patch(e.id,oc,600)}
  else if(ev.target.dataset.sig){
    var v=ev.target.value,k=ev.target.dataset.sig,val=ev.target.type==='number'?(v===''?null:+v):v;
    if(v2){var sg=JSON.parse(JSON.stringify(e.cur.signals||{}));if(val===null||val==='')delete sg[k];else sg[k]=val;saveRow(e,{signals:sg},600)}
    else{var o={signals:{}};o.signals[k]=val;patch(e.id,o,600)}
  }
});
$('#drawer').addEventListener('change',function(ev){
  if(ev.target.id==='sdec')return;   /* decision is only a label: it never limits the reasons */
  if(ev.target.id==='sreason')return;
  render()});
$('#q').addEventListener('input',function(ev){S.q=ev.target.value;renderTable(stats(F()))});
$('#chips').addEventListener('click',function(ev){
  var b=ev.target.closest('[data-f]');if(!b)return;S.filter=b.dataset.f;
  [].forEach.call($('#chips').children,function(c){c.setAttribute('aria-pressed',String(c===b))});
  renderTable(stats(F()));
});
$('#sf').addEventListener('change',function(ev){S.stage=ev.target.value;renderTable(stats(F()))});
$('#addf').addEventListener('submit',function(ev){
  ev.preventDefault();var i=$('#addn'),v=i.value.trim();if(!v)return;addEntity(v);i.value='';
});
/* move and drag */
var drag=null,justDrag=false;
function moveTo(id,t){
  var e=S.ents.find(function(x){return x.id===id});if(!e)return;
  var f=FUNNELS[e.funnel]||F();if(t<1||t>=f.stages.length)return;
  var skip=(e.skip||[]).filter(function(x){return x<t});
  if(t>e.stage){for(var k=e.stage+1;k<t;k++){if(skip.indexOf(k)<0)skip.push(k)}}
  var from=e.stage,was=e.out,o={stage:t,out:false,skip:skip};
  if(was){o.lossStage=null;o.lossReason=null;o.lossNote=null}
  patch(id,o,0);
  logEv(e,was?'Reinstated':(t<from?'Moved back':(t>from+1?'Skipped':'Advanced')),from,t,null,(t>from+1&&!was)?('Passed '+(t-from-1)+' stage(s)'):null);
}
function rowAt(x,y){var el=document.elementFromPoint(x,y);return el&&el.closest?el.closest('.row'):null}
function clearDrop(){[].forEach.call(document.querySelectorAll('.row.drop'),function(r){r.classList.remove('drop')})}
document.addEventListener('pointerdown',function(ev){
  var d=ev.target.closest&&ev.target.closest('.dot[data-id]');
  if(!d||S.ro||(ev.pointerType==='mouse'&&ev.button!==0))return;
  drag={id:d.dataset.id,x:ev.clientX,y:ev.clientY,on:false,ghost:null};
});
document.addEventListener('pointermove',function(ev){
  if(!drag)return;
  if(!drag.on){
    if(Math.abs(ev.clientX-drag.x)+Math.abs(ev.clientY-drag.y)<8)return;
    var e=S.ents.find(function(x){return x.id===drag.id});if(!e){drag=null;return}
    drag.on=true;$('#tip').hidden=true;
    var g=document.createElement('div');g.className='dot ghost';g.textContent=ini(e.name);document.body.appendChild(g);drag.ghost=g;
    document.body.classList.add('dragging');
  }
  drag.ghost.style.left=ev.clientX+'px';drag.ghost.style.top=ev.clientY+'px';
  clearDrop();var r=rowAt(ev.clientX,ev.clientY);if(r&&+r.dataset.i>0)r.classList.add('drop');
});
function endDrag(ev,ok){
  if(!drag)return;var d=drag;drag=null;
  if(!d.on)return;
  document.body.classList.remove('dragging');d.ghost.remove();clearDrop();
  justDrag=true;setTimeout(function(){justDrag=false},300);
  if(!ok)return;
  var r=rowAt(ev.clientX,ev.clientY);if(!r)return;
  var t=+r.dataset.i,e=S.ents.find(function(x){return x.id===d.id});if(!e)return;
  if(t===0){toast('Reach is a count, not a stage. Drop on a stage below it.');return}
  if(t===e.stage&&!e.out)return;
  if(FUNNELS[e.funnel].v2){
    if(e.out){toast('Restore this candidate first.');return}
    if(t<e.stage){toast('Candidates cannot move backward.');return}
    advance(e,t);return;
  }
  var nm=F().stages[t].name;
  moveTo(d.id,t);render();if(S.open===d.id)renderDrawer();
  toast(e.name+' moved to '+nm);
}
document.addEventListener('pointerup',function(ev){endDrag(ev,true)});
document.addEventListener('pointercancel',function(ev){endDrag(ev,false)});

/* tooltip */
var tip=$('#tip');
function showTip(el){var t=el.getAttribute('data-tip');if(!t)return;tip.textContent=t;tip.hidden=false;
  var r=el.getBoundingClientRect(),tw=tip.offsetWidth;
  tip.style.left=Math.max(8,Math.min(innerWidth-tw-8,r.left+r.width/2-tw/2))+'px';
  tip.style.top=Math.max(8,r.top-tip.offsetHeight-8)+'px'}
document.addEventListener('pointerover',function(ev){var el=ev.target.closest('[data-tip]');if(el)showTip(el)});
document.addEventListener('pointerout',function(ev){if(ev.target.closest('[data-tip]'))tip.hidden=true});
document.addEventListener('focusin',function(ev){var el=ev.target.closest('[data-tip]');if(el)showTip(el)});
document.addEventListener('focusout',function(){tip.hidden=true});
window.addEventListener('scroll',function(){tip.hidden=true},{passive:true});

/* ---------- boot ---------- */
renderTabs();renderStageSelect();render();
(async function(){
  var slow=null;
  try{var g=await db.auth.getSession(),ss=g.data&&g.data.session;if(!ss){location.href='index.html';return}
    var pf=await db.from('vtm_users').select('role,active').eq('auth_user_id',ss.user.id).single();
    if(!pf.data||pf.data.active===false||pf.data.role!=='admin'){location.href='dashboard.html';return}
    sb=db;document.body.style.visibility='visible'}catch(e){location.href='index.html';return}
  if(!sb){S.status='local';Object.keys(FUNNELS).forEach(function(k){S.lr[k]=defLR(k)});render();return}
  slow=setTimeout(function(){if(S.status==='loading'){S.status='slow';render()}},10000);
  async function loadAll(){
    var ks=Object.keys(FUNNELS);
    var res=await Promise.all(ks.map(function(k){return sb.from(FUNNELS[k].table).select('*').order('updated_at')}));
    var fsR=await sb.from('funnel_stages').select('*').eq('funnel','hiring');
    var srR={data:[]};
    clearTimeout(slow);
    if(fsR.error||srR.error||res.some(function(x){return x.error})){S.status='error';render();return}
    S.ents=[];res.forEach(function(x,i){S.ents=S.ents.concat(FUNNELS[ks[i]].v2?entsFromCS(x.data):(x.data||[]).map(function(r){return fromRow(r,ks[i])}))});
    var ap=await sb.from('mulai_applications').select('*'),am={};
    (ap.data||[]).forEach(function(x){am[x.application_id]=x});
    S.ents.forEach(function(e){var x=am[e.applicantId];if(x){e.app=x;e.appliedAt=x.created_at}});
    S.lr={};ks.forEach(function(k){S.lr[k]={};DEC(k).forEach(function(g){S.lr[k][g]=[]})});
    (srR.data||[]).forEach(function(r){var l=S.lr[r.funnel];if(!l)return;var d=DEC(r.funnel);l[d.indexOf(r.decision)>=0?r.decision:d[0]].push(r.reason)});
    ks.forEach(function(k){DEC(k).forEach(function(g){S.lr[k][g].sort()})});
    (fsR.data||[]).forEach(function(r){var st=FUNNELS[r.funnel]&&FUNNELS[r.funnel].stages[r.position];if(st){st.mand=r.mandatory;st.ev=r.has_eval}});
    S.status='live';render();
    var dr=$('#drawer');if(S.open&&!dr.contains(document.activeElement))renderDrawer();
  }
  reload=loadAll;
  await loadAll();
  var rt=null;
  var onCh=function(){clearTimeout(rt);rt=setTimeout(loadAll,400)};sb.channel('cand').on('postgres_changes',{event:'*',schema:'public',table:'candidate_stages'},onCh).subscribe();
})();
})();
