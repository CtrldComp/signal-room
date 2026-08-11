// ---- Scene definitions ------------------------------------------------
// weights are 0-1 per layer: hum, static, alarm, drips, wind
const SCENES = [
  { id:"engine",    name:"Engine Room",       glyph:"⚙",
    weights:{ hum:.90, static:.20, alarm:0,   drips:.10, wind:.30 } },
  { id:"bridge",    name:"Bridge Alert",      glyph:"▲",
    weights:{ hum:.45, static:.35, alarm:.75, drips:.15, wind:.10 } },
  { id:"corridor",  name:"Derelict Corridor", glyph:"▯",
    weights:{ hum:.25, static:.45, alarm:0,   drips:.35, wind:.60 } },
  { id:"sonar",     name:"Submarine Sonar",   glyph:"◉",
    weights:{ hum:.55, static:.25, alarm:.10, drips:.70, wind:.20 } },
  { id:"server",    name:"Server Farm",       glyph:"▤",
    weights:{ hum:.65, static:.10, alarm:0,   drips:.05, wind:.80 } },
  { id:"station",   name:"Abandoned Station", glyph:"○",
    weights:{ hum:.35, static:.55, alarm:0,   drips:.30, wind:.50 } },
];

const LAYER_KEYS = ["hum","static","alarm","drips","wind"];
const LAYER_LABELS = { hum:"Hum", static:"Radio / Static", alarm:"Alarm", drips:"Drips / Pings", wind:"Wind / Air" };

// keyword -> layer boosts, for free-text prompts
const KEYWORD_MAP = [
  { re:/alarm|alert|warning|siren|breach|klaxon/i, layer:"alarm", boost:.6 },
  { re:/engine|reactor|core|drive|turbine|generator|machine/i, layer:"hum", boost:.4 },
  { re:/radio|chatter|static|comm|transmission|broadcast/i, layer:"static", boost:.4 },
  { re:/drip|water|leak|sonar|ping|pipe|coolant/i, layer:"drips", boost:.4 },
  { re:/wind|air|vent|fan|corridor|empty|abandoned|hallway/i, layer:"wind", boost:.4 },
  { re:/submarine|sub\b|hull|depth/i, layer:"drips", boost:.3 },
  { re:/server|data ?center|farm/i, layer:"wind", boost:.4 },
];

function textToWeights(text){
  const w = { hum:.3, static:.3, alarm:0, drips:.2, wind:.3 };
  const lower = text.toLowerCase();
  let matched = false;
  for(const k of KEYWORD_MAP){
    if(k.re.test(lower)){ w[k.layer] = Math.min(1, w[k.layer] + k.boost); matched = true; }
  }
  if(!matched){
    // fall back: hash the text into a pseudo-random but stable variant of a base scene
    let h = 0;
    for(let i=0;i<lower.length;i++) h = (h*31 + lower.charCodeAt(i)) >>> 0;
    const base = SCENES[h % SCENES.length];
    return { ...base.weights };
  }
  return w;
}

// ---- Audio engine -------------------------------------------------------
class AmbienceEngine{
  constructor(){
    this.ctx = null;
    this.master = null;
    this.analyser = null;
    this.layers = {};
    this.timers = [];
    this.running = false;
  }

  start(){
    if(this.ctx) return;
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.7;
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.master.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);

    this._buildHum();
    this._buildWind();
    this._buildStatic();
    this._buildAlarm();
    this._buildDrips();
    this.running = true;
  }

  _layerGain(key, initial){
    const g = this.ctx.createGain();
    g.gain.value = initial;
    g.connect(this.master);
    this.layers[key] = g;
    return g;
  }

  _noiseBuffer(seconds=2){
    const rate = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, rate*seconds, rate);
    const data = buf.getChannelData(0);
    for(let i=0;i<data.length;i++) data[i] = Math.random()*2-1;
    return buf;
  }

  _buildHum(){
    const g = this._layerGain("hum", 0);
    const freqs = [42, 63.5, 84];
    freqs.forEach((f, i)=>{
      const osc = this.ctx.createOscillator();
      osc.type = i===1 ? "sawtooth" : "sine";
      osc.frequency.value = f;
      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 0.05 + i*0.03;
      const lfoGain = this.ctx.createGain();
      lfoGain.gain.value = 3 + i;
      lfo.connect(lfoGain);
      lfoGain.connect(osc.detune);
      const lp = this.ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 220 - i*30;
      const og = this.ctx.createGain();
      og.gain.value = 0.5 / freqs.length;
      osc.connect(lp); lp.connect(og); og.connect(g);
      osc.start(); lfo.start();
    });
  }

  _buildWind(){
    const g = this._layerGain("wind", 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuffer(4);
    src.loop = true;
    const bp = this.ctx.createBiquadFilter();
    bp.type = "lowpass";
    bp.frequency.value = 500;
    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 250;
    lfo.connect(lfoGain); lfoGain.connect(bp.frequency);
    src.connect(bp); bp.connect(g);
    src.start(); lfo.start();
  }

  _buildStatic(){
    const g = this._layerGain("static", 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuffer(3);
    src.loop = true;
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 1400;
    bp.Q.value = 0.8;
    const burstGain = this.ctx.createGain();
    burstGain.gain.value = 0.15;
    src.connect(bp); bp.connect(burstGain); burstGain.connect(g);
    src.start();
    this._staticGain = burstGain;
    const scheduleBurst = ()=>{
      if(!this.running) return;
      const now = this.ctx.currentTime;
      const peak = 0.1 + Math.random()*0.35;
      burstGain.gain.cancelScheduledValues(now);
      burstGain.gain.setValueAtTime(burstGain.gain.value, now);
      burstGain.gain.linearRampToValueAtTime(peak, now + 0.08);
      burstGain.gain.linearRampToValueAtTime(0.05, now + 0.3 + Math.random()*0.6);
      bp.frequency.setValueAtTime(700 + Math.random()*2200, now);
      const t = setTimeout(scheduleBurst, 900 + Math.random()*2600);
      this.timers.push(t);
    };
    scheduleBurst();
  }

  _buildAlarm(){
    const g = this._layerGain("alarm", 0);
    const osc = this.ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = 440;
    const pulse = this.ctx.createGain();
    pulse.gain.value = 0;
    osc.connect(pulse); pulse.connect(g);
    osc.start();
    this._alarmOsc = osc;
    const pulseCycle = ()=>{
      if(!this.running) return;
      const now = this.ctx.currentTime;
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.linearRampToValueAtTime(660, now + 0.35);
      osc.frequency.linearRampToValueAtTime(420, now + 0.7);
      pulse.gain.cancelScheduledValues(now);
      pulse.gain.setValueAtTime(0, now);
      pulse.gain.linearRampToValueAtTime(0.5, now + 0.06);
      pulse.gain.linearRampToValueAtTime(0, now + 0.65);
      const t = setTimeout(pulseCycle, 1800);
      this.timers.push(t);
    };
    pulseCycle();
  }

  _buildDrips(){
    const g = this._layerGain("drips", 0);
    const scheduleDrip = ()=>{
      if(!this.running) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      osc.type = "sine";
      const freq = 900 + Math.random()*1400;
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(80,freq*0.5), now + 0.18);
      const eg = this.ctx.createGain();
      eg.gain.setValueAtTime(0.001, now);
      eg.gain.linearRampToValueAtTime(0.6, now + 0.008);
      eg.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
      osc.connect(eg); eg.connect(g);
      osc.start(now); osc.stop(now + 0.3);
      const density = Math.max(0.15, this.layers.drips.gain.value);
      const gap = (2500 / density) * (0.5 + Math.random());
      const t = setTimeout(scheduleDrip, gap);
      this.timers.push(t);
    };
    scheduleDrip();
  }

  setWeights(weights, immediate=false){
    if(!this.ctx) return;
    const now = this.ctx.currentTime;
    LAYER_KEYS.forEach(key=>{
      const g = this.layers[key];
      if(!g) return;
      const target = weights[key] ?? 0;
      if(immediate){
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(target, now);
      } else {
        g.gain.setTargetAtTime(target, now, 1.1);
      }
    });
  }

  setMaster(v){ if(this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05); }

  pause(){ if(this.ctx && this.ctx.state==="running") this.ctx.suspend(); }
  resume(){ if(this.ctx && this.ctx.state==="suspended") this.ctx.resume(); }
}

// ---- Visual: radar-scope canvas -----------------------------------------
function startScope(engine){
  const canvas = document.getElementById("scope");
  const ctx = canvas.getContext("2d");
  let w, h, dpr;
  function resize(){
    dpr = Math.min(2, window.devicePixelRatio||1);
    w = canvas.width = innerWidth*dpr;
    h = canvas.height = innerHeight*dpr;
    canvas.style.width = innerWidth+"px";
    canvas.style.height = innerHeight+"px";
  }
  resize();
  window.addEventListener("resize", resize);

  const data = new Uint8Array(128);
  let sweep = 0;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function frame(){
    requestAnimationFrame(frame);
    if(engine.analyser){
      engine.analyser.getByteFrequencyData(data);
    }
    const cx = w/2, cy = h/2;
    const r = Math.min(w,h)*0.46;

    ctx.fillStyle = "rgba(13,15,14,0.16)";
    ctx.fillRect(0,0,w,h);

    // concentric rings
    ctx.strokeStyle = "rgba(224,160,40,0.07)";
    ctx.lineWidth = 1*dpr;
    for(let i=1;i<=4;i++){
      ctx.beginPath();
      ctx.arc(cx, cy, r*i/4, 0, Math.PI*2);
      ctx.stroke();
    }

    // audio bars around the ring
    const bass = data.slice(0,16).reduce((a,b)=>a+b,0)/16/255;
    for(let i=0;i<64;i++){
      const v = data[i]/255;
      const ang = (i/64)*Math.PI*2;
      const rr = r*0.55 + v*r*0.4;
      const x1 = cx + Math.cos(ang)*r*0.55;
      const y1 = cy + Math.sin(ang)*r*0.55;
      const x2 = cx + Math.cos(ang)*rr;
      const y2 = cy + Math.sin(ang)*rr;
      ctx.strokeStyle = `rgba(224,160,40,${0.08+v*0.4})`;
      ctx.lineWidth = 1.4*dpr;
      ctx.beginPath();
      ctx.moveTo(x1,y1); ctx.lineTo(x2,y2);
      ctx.stroke();
    }

    // sweep
    if(!reduced){
      sweep += 0.006 + bass*0.01;
      const grad = ctx.createConicGradient ? ctx.createConicGradient(sweep, cx, cy) : null;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx,cy);
      ctx.arc(cx, cy, r, sweep, sweep+0.5);
      ctx.closePath();
      ctx.fillStyle = "rgba(79,179,173,0.05)";
      ctx.fill();
      ctx.restore();
    }

    ctx.strokeStyle = "rgba(79,179,173,0.15)";
    ctx.beginPath(); ctx.arc(cx,cy,r,0,Math.PI*2); ctx.stroke();
  }
  requestAnimationFrame(frame);
}

// ---- UI wiring ------------------------------------------------------------
(function(){
  const engine = new AmbienceEngine();
  const gate = document.getElementById("gate");
  const consoleEl = document.getElementById("console");
  const statusDot = document.getElementById("statusDot");
  const sceneGrid = document.getElementById("sceneGrid");
  const slidersEl = document.getElementById("sliders");
  const sceneNameEl = document.getElementById("sceneName");
  const masterVol = document.getElementById("masterVol");
  const pauseBtn = document.getElementById("pauseBtn");
  const promptForm = document.getElementById("promptForm");
  const promptInput = document.getElementById("promptInput");
  const clockEl = document.getElementById("clock");

  let currentWeights = { ...SCENES[0].weights };

  // clock
  setInterval(()=>{
    clockEl.textContent = new Date().toTimeString().slice(0,8);
  }, 1000);

  // build scene buttons
  SCENES.forEach(scene=>{
    const btn = document.createElement("button");
    btn.className = "scene-btn";
    btn.type = "button";
    btn.innerHTML = `<span class="glyph">${scene.glyph}</span><span>${scene.name}</span>`;
    btn.addEventListener("click", ()=>{
      applyWeights(scene.weights, scene.name);
      [...sceneGrid.children].forEach(c=>c.classList.remove("active"));
      btn.classList.add("active");
    });
    scene.el = btn;
    sceneGrid.appendChild(btn);
  });

  // build sliders
  const sliderRefs = {};
  LAYER_KEYS.forEach(key=>{
    const row = document.createElement("div");
    row.className = "slider-row";
    row.innerHTML = `
      <label for="s_${key}">${LAYER_LABELS[key]}</label>
      <input type="range" id="s_${key}" min="0" max="100" value="0">
      <output id="o_${key}">0%</output>
    `;
    slidersEl.appendChild(row);
    const input = row.querySelector("input");
    const output = row.querySelector("output");
    sliderRefs[key] = { input, output };
    input.addEventListener("input", ()=>{
      const v = Number(input.value)/100;
      output.textContent = input.value+"%";
      currentWeights[key] = v;
      engine.setWeights(currentWeights);
    });
  });

  function applyWeights(weights, label){
    currentWeights = { hum:0,static:0,alarm:0,drips:0,wind:0, ...weights };
    LAYER_KEYS.forEach(key=>{
      const v = Math.round((currentWeights[key]||0)*100);
      sliderRefs[key].input.value = v;
      sliderRefs[key].output.textContent = v+"%";
    });
    engine.setWeights(currentWeights);
    sceneNameEl.textContent = label || "custom";
  }

  promptForm.addEventListener("submit", (e)=>{
    e.preventDefault();
    const text = promptInput.value.trim();
    if(!text) return;
    [...sceneGrid.children].forEach(c=>c.classList.remove("active"));
    applyWeights(textToWeights(text), text);
  });

  masterVol.addEventListener("input", ()=>{
    engine.setMaster(Number(masterVol.value)/100);
  });

  pauseBtn.addEventListener("click", ()=>{
    if(engine.ctx && engine.ctx.state === "running"){
      engine.pause();
      pauseBtn.textContent = "RESUME";
      pauseBtn.classList.add("paused");
      statusDot.classList.remove("live");
    } else {
      engine.resume();
      pauseBtn.textContent = "PAUSE";
      pauseBtn.classList.remove("paused");
      statusDot.classList.add("live");
    }
  });

  document.getElementById("engageBtn").addEventListener("click", ()=>{
    engine.start();
    startScope(engine);
    applyWeights(SCENES[0].weights, SCENES[0].name);
    SCENES[0].el.classList.add("active");
    engine.setMaster(Number(masterVol.value)/100);
    gate.hidden = true;
    consoleEl.hidden = false;
    statusDot.classList.add("live");
  }, { once:true });
})();
