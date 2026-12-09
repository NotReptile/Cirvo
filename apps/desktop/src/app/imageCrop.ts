import { getLocale } from "./i18n";

const en = () => getLocale() === "en";

// Keep the input outside the render tree while Windows owns the file dialog.
export async function chooseImageFile(emoji = false): Promise<File | null> {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = emoji ? ".gif,.png,.jpg,.jpeg" : ".gif,.png,.jpg,.jpeg,.webp,.avif";
  input.hidden = true;
  document.body.append(input);
  let file: File | null;
  try {
    file = await new Promise<File | null>(resolve => {
      input.onchange = () => resolve(input.files?.[0] ?? null);
      input.oncancel = () => resolve(null);
      input.click();
    });
  } finally { input.remove(); }
  if (!file) return null;
  let header: string;
  try { header = await file.slice(0, 6).text(); }
  catch {
    throw new Error(en() ? "Windows could not read this image. Download the file to this device and try again." :
      "Windows не удалось прочитать изображение. Скачайте файл на устройство и выберите его снова.");
  }
  if ((header === "GIF89a" || header === "GIF87a") && file.type !== "image/gif")
    return new File([file], file.name, {type:"image/gif"});
  return file;
}

export function cropControls(): string {
  return `<label class="crop-zoom">${en() ? "Zoom" : "Масштаб"}<input name="zoom" type="range" min="1" max="4" step=".02" value="1" style="--val:0%"><output>100%</output></label>`;
}

export function bindCrop(host: HTMLElement, file: File, url: string, size: number, avatar: boolean) {
  const box = host.querySelector<HTMLElement>(".crop-frame")!;
  const image = box.querySelector<HTMLImageElement>("img")!;
  const slider = host.querySelector<HTMLInputElement>('[name="zoom"]')!;
  const frames = host.querySelectorAll<HTMLElement>(".crop-frame");
  let x = 0.5;
  let y = 0.5;
  function geometry() {
    const w = image.naturalWidth;
    const h = image.naturalHeight;
    const side = (avatar ? Math.min(w,h) : Math.max(w,h)) / Number(slider.value);
    return {side, w, h, left: (w-side)*x, top: (h-side)*y};
  }
  function paint() {
    const scale = slider.valueAsNumber;
    slider.style.setProperty("--val", ((scale - 1) / 3 * 100) + "%");
    host.querySelector("output")!.textContent = Math.round(scale * 100) + "%";
    const {w,h,side,left,top} = geometry();
    if (!side) return;
    for (const frame of frames) {
      const img = frame.querySelector("img")!;
      Object.assign(img.style, {width: `${100*w/side}%`, height: `${100*h/side}%`, left: `${-100*left/side}%`, top: `${-100*top/side}%`});
    }
  }
  image.onload = paint;
  for (const frame of frames) frame.querySelector("img")!.src = url;
  slider.oninput = paint;
  function zoomByWheel(event: WheelEvent) {
    if (!event.deltaY) return;
    event.preventDefault();
    const delta = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY : Math.sign(event.deltaY) * 100;
    slider.value = String(slider.valueAsNumber * Math.exp(-Math.max(-200, Math.min(200, delta)) / 650));
    paint();
  }
  box.addEventListener("wheel", zoomByWheel, {passive:false});
  slider.addEventListener("wheel", zoomByWheel, {passive:false});
  paint();
  box.onpointerdown = e => {
    if (e.button !== 0) return;
    box.setPointerCapture(e.pointerId);
    const startX = x, startY = y, px = e.clientX, py = e.clientY;
    const {w,h,side} = geometry();
    const scale = side/box.clientWidth;
    box.onpointermove = move => {
      if (move.pointerId !== e.pointerId) return;
      if (w !== side) x = Math.max(0, Math.min(1,startX-(move.clientX-px)*scale/(w-side)));
      if (h !== side) y = Math.max(0, Math.min(1,startY-(move.clientY-py)*scale/(h-side)));
      paint();
    };
    box.onlostpointercapture = () => { box.onpointermove = null; };
  };
  return async (): Promise<File> => {
    await image.decode();
    const {side,left,top,w,h} = geometry();
    if (Number(slider.value) === 1 && (!avatar || w === h) && Math.max(w,h) <= (avatar ? 2048 : 512) &&
        (avatar || file.size <= 2*1024*1024)) return file;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = Math.min(size, Math.max(1,Math.round(side)));
    const ctx = canvas.getContext("2d", {willReadFrequently: file.type === "image/gif"})!;
    function draw(source: CanvasImageSource) {
      ctx.clearRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(source,-left*canvas.width/side,-top*canvas.height/side,w*canvas.width/side,h*canvas.height/side);
    }
    const filename = file.name.replace(/\.[^.]*$/, "");
    if (file.type !== "image/gif") {
      draw(image);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve,"image/png"));
      if (!blob) throw new Error(en() ? "Image encoding failed" : "Не удалось сохранить изображение");
      return new File([blob], filename+".png",{type:"image/png"});
    }
    if (typeof ImageDecoder !== "function") throw new Error(en() ? "GIF cropping requires an updated browser" : "Для кадрирования GIF обновите WebView или браузер");
    const {GIFEncoder, quantize, applyPalette} = await import("gifenc");
    const decoder = new ImageDecoder({type:"image/gif", data:await file.arrayBuffer()});
    const encoder = GIFEncoder();
    try {
      await decoder.tracks.ready;
      await decoder.completed;
      const track = decoder.tracks.selectedTrack!;
      for(let i=0;i<track.frameCount;i++){
        const {image: frame} = await decoder.decode({frameIndex:i});
        try {
          draw(frame);
          const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
          const palette=quantize(pixels,256,{format:"rgba4444",oneBitAlpha:true});
          const transparentIndex=palette.findIndex(color=>color[3]===0);
          encoder.writeFrame(applyPalette(pixels,palette,"rgba4444"),canvas.width,canvas.height,{
            palette, delay:(frame.duration ?? 100000)/1000, repeat: !Number.isFinite(track.repetitionCount) ? 0 : track.repetitionCount || -1,
            transparent:transparentIndex>=0, transparentIndex:Math.max(0,transparentIndex),dispose:2
          });
        } finally {frame.close();}
      }
      encoder.finish();
      return new File([new Uint8Array(encoder.bytes())],filename+".gif",{type:"image/gif"});
    } finally {decoder.close();}
  };
}

export function chooseAvatarCrop(file: File): Promise<File | null> {
  const dialog = document.createElement("dialog");
  dialog.className = "ep-preview avatar-crop";
  const url = URL.createObjectURL(file);
  dialog.innerHTML = `<form><h3>${en() ? "Profile picture" : "Аватар"}</h3>
    <div class="avatar-crop-layout">
      <div class="avatar-crop-stage"><div class="crop-frame"><img alt="" draggable="false"></div></div>
      <div class="avatar-crop-details"><strong>${en() ? "Preview" : "Предпросмотр"}</strong>
        <div class="avatar-crop-samples"><span class="crop-frame"><img alt=""></span><span class="crop-frame"><img alt=""></span></div>
        ${cropControls()}<small>${en() ? "Drag to frame your picture. Scroll to zoom." : "Перетащите изображение, чтобы выбрать область. Колесо меняет масштаб."}</small>
      </div></div>
    <p role="status"></p><footer><button type="button" class="ghost">${en() ? "Cancel" : "Отмена"}</button>
    <button class="primary">${en() ? "Apply" : "Применить"}</button></footer></form>`;
  document.body.append(dialog);
  const output = bindCrop(dialog,file,url,512,true);
  dialog.showModal();
  return new Promise(resolve => {
    let result: File | null = null;
    dialog.onclose = () => {URL.revokeObjectURL(url); dialog.remove(); resolve(result);};
    dialog.querySelector("button")!.onclick = () => dialog.close();
    dialog.querySelector("form")!.onsubmit = async event => {
      event.preventDefault();
      const submit = dialog.querySelector<HTMLButtonElement>(".primary")!;
      if (submit.disabled) return;
      submit.disabled = true;
      try {result = await output(); dialog.close();}
      catch(error){dialog.querySelector("[role=status]")!.textContent = String(error);}
      finally {submit.disabled = false;}
    };
  });
}
