import { useEffect, useRef, useState } from 'react';

// Convierte audio mono (Float32) a un archivo WAV de 16 bits.
function encodeWav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const txt = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  txt(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); txt(8, 'WAVE'); txt(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  txt(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

// El navegador graba en webm/mp4; se decodifica y se guarda como WAV a 16 kHz para que el backend lo lea sin ffmpeg.
async function aWav(blob) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx({ sampleRate: 16000 });
  try {
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
    const mono = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const d = audio.getChannelData(c);
      for (let i = 0; i < audio.length; i++) mono[i] += d[i] / audio.numberOfChannels;
    }
    return { file: new File([encodeWav(mono, audio.sampleRate)], 'grabacion.wav', { type: 'audio/wav' }), seg: audio.duration };
  } finally { ctx.close(); }
}

const SIN_PERMISO = 'No tenemos permiso para usar el micrófono. Actívalo en el navegador e inténtalo de nuevo.';
const SIN_MIC = 'No encontramos un micrófono conectado.';
const ERRORES = { NotAllowedError: SIN_PERMISO, SecurityError: SIN_PERMISO, NotFoundError: SIN_MIC, OverconstrainedError: SIN_MIC,
  NotReadableError: 'El micrófono está siendo usado por otra aplicación.' };

const Mic = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" style={{ marginRight: '.5rem', verticalAlign: '-2px' }}>
    <path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11z" fill="currentColor" />
  </svg>
);

export default function Recorder({ minSeg, maxSeg, onAudio, onError }) {
  const soporta = typeof window !== 'undefined' && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && !!window.MediaRecorder;
  const [fase, setFase] = useState('idle'); // idle | asking | recording | processing
  const [seg, setSeg] = useState(0);
  const rec = useRef(null), stream = useRef(null), ctx = useRef(null), raf = useRef(0), t0 = useRef(0);
  const chunks = useRef([]), cancelado = useRef(false), barras = useRef([]), cb = useRef({});
  cb.current = { onAudio, onError, minSeg };

  const limpiar = () => {
    cancelAnimationFrame(raf.current);
    stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null;
    ctx.current?.close().catch(() => {}); ctx.current = null;
  };
  useEffect(() => () => {
    cancelado.current = true;
    if (rec.current?.state === 'recording') rec.current.stop();
    limpiar();
  }, []);

  const finalizar = async () => {
    const blob = new Blob(chunks.current, { type: rec.current?.mimeType || 'audio/webm' });
    limpiar();
    if (cancelado.current) { setFase('idle'); return; }
    setFase('processing');
    try {
      const { file, seg: dur } = await aWav(blob);
      setFase('idle');
      if (dur < cb.current.minSeg) cb.current.onError(`La grabación dura ${dur.toFixed(1)} s y necesitamos al menos ${cb.current.minSeg} s. Inténtalo de nuevo.`);
      else cb.current.onAudio(file);
    } catch {
      setFase('idle');
      cb.current.onError('No pudimos procesar la grabación. Inténtalo de nuevo.');
    }
  };

  const detener = () => { cancelAnimationFrame(raf.current); if (rec.current?.state === 'recording') rec.current.stop(); };
  const cancelar = () => { cancelado.current = true; detener(); };

  const empezar = async () => {
    onError('');
    setFase('asking');
    try {
      // Sin filtros del navegador (ruido, ganancia): se conserva la señal tal como entra por el micrófono.
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      stream.current = s;
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m));
      const mr = new MediaRecorder(s, mime ? { mimeType: mime } : undefined);
      chunks.current = []; cancelado.current = false;
      mr.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      mr.onstop = finalizar;
      rec.current = mr; mr.start();

      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ac = new Ctx(); ac.resume?.(); ctx.current = ac;
      const an = ac.createAnalyser(); an.fftSize = 64; ac.createMediaStreamSource(s).connect(an);
      const datos = new Uint8Array(an.frequencyBinCount);
      t0.current = performance.now(); let ultimo = 0;
      setSeg(0); setFase('recording');
      const tick = () => {
        const t = (performance.now() - t0.current) / 1000;
        an.getByteFrequencyData(datos);
        barras.current.forEach((el, i) => { if (el) el.style.transform = `scaleY(${0.12 + 0.88 * Math.pow((datos[i + 1] || 0) / 255, 0.8)})`; });
        if (t - ultimo >= 0.1) { ultimo = t; setSeg(t); }
        if (t >= maxSeg) return detener();
        raf.current = requestAnimationFrame(tick);
      };
      raf.current = requestAnimationFrame(tick);
    } catch (e) {
      limpiar(); setFase('idle');
      onError(ERRORES[e.name] || 'No pudimos iniciar la grabación.');
    }
  };

  if (!soporta) {
    return (
      <div className="rec">
        <strong>Graba tu voz</strong>
        <span>{window.isSecureContext ? 'Tu navegador no permite grabar audio.' : 'La grabación necesita una conexión segura (https) o localhost.'}</span>
      </div>
    );
  }
  if (fase === 'asking' || fase === 'processing') {
    return (
      <div className="rec" role="status">
        <strong>{fase === 'asking' ? 'Esperando permiso…' : 'Preparando tu grabación…'}</strong>
        <span>{fase === 'asking' ? 'Acepta el uso del micrófono en tu navegador.' : 'Un momento.'}</span>
      </div>
    );
  }
  if (fase === 'recording') {
    return (
      <div className="rec">
        <span className="sr" role="status">Grabando</span>
        <div className="rec-time"><span className="rec-dot" aria-hidden="true" />{seg.toFixed(1)} s</div>
        <div className="rec-meter" aria-hidden="true">
          {Array.from({ length: 16 }, (_, i) => <i key={i} ref={(el) => { barras.current[i] = el; }} />)}
        </div>
        <div className="rec-progress" aria-hidden="true"><i style={{ width: `${Math.min(100, (seg / minSeg) * 100)}%` }} /></div>
        <span>{seg < minSeg ? `Sigue hablando… faltan ${Math.ceil(minSeg - seg)} s` : 'Ya puedes detener la grabación'}</span>
        <div className="rec-btns">
          <button className="btn btn--dark" onClick={detener} disabled={seg < minSeg}>Detener y analizar</button>
          <button className="btn btn--dark" onClick={cancelar}>Cancelar</button>
        </div>
      </div>
    );
  }
  return (
    <div className="rec">
      <strong>Graba tu voz</strong>
      <span>Mínimo {minSeg} s · hasta {maxSeg} s</span>
      <button className="btn btn--dark" onClick={empezar}><Mic />Empezar a grabar</button>
    </div>
  );
}
