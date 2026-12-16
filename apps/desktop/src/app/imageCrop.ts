import { getLocale, t } from "./i18n";
import { icon } from "./icons";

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
  const fit = host.querySelector<HTMLButtonElement>("[data-crop-fit]");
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
    const min = Number(slider.min);
    slider.style.setProperty("--val", ((scale - min) / (Number(slider.max) - min) * 100) + "%");
    const percent = Math.round(scale * 100) + "%";
    slider.setAttribute("aria-valuetext", percent);
    host.querySelector("output")!.textContent = percent;
    const {w,h,side,left,top} = geometry();
    if (!side) return;
    for (const frame of frames) {
      const img = frame.querySelector("img")!;
      Object.assign(img.style, {width: `${100*w/side}%`, height: `${100*h/side}%`, left: `${-100*left/side}%`, top: `${-100*top/side}%`});
    }
  }
  image.onload = () => {
    if (fit) {
      // The idle icon is circular. Its diameter must accommodate the whole diagonal.
      const {naturalWidth: w, naturalHeight: h} = image;
      slider.step = "any";
      slider.min = String(Math.min(w, h) / Math.hypot(w, h));
    }
    paint();
  };
  function center(zoom: string) {
    x = y = 0.5;
    slider.value = zoom;
    paint();
  }
  if (fit) {
    fit.onclick = () => center(slider.min);
    host.querySelector<HTMLButtonElement>("[data-crop-reset]")!.onclick = () => center("1");
  }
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
  function pan(startX: number, startY: number, dx: number, dy: number) {
    const {w,h,side} = geometry();
    const scale = side / box.clientWidth;
    if (Math.abs(w - side) > 1e-6) x = Math.max(0, Math.min(1, startX - dx * scale / (w - side)));
    if (Math.abs(h - side) > 1e-6) y = Math.max(0, Math.min(1, startY - dy * scale / (h - side)));
    paint();
  }
  box.onkeydown = e => {
    const step = e.shiftKey ? 16 : 4;
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    pan(x, y, dx, dy);
  };
  box.onpointerdown = e => {
    if (e.button !== 0) return;
    box.setPointerCapture(e.pointerId);
    const startX = x, startY = y, px = e.clientX, py = e.clientY;
    box.onpointermove = move => {
      if (move.pointerId !== e.pointerId) return;
      pan(startX, startY, move.clientX - px, move.clientY - py);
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
  return showImageCrop(file, "profile");
}

export function chooseWorkspaceIconCrop(file: File, action: "apply" | "save"): Promise<File | null> {
  return showImageCrop(file, action === "save" ? "workspace-menu" : "workspace-settings");
}

async function showImageCrop(file: File, target: "profile" | "workspace-settings" | "workspace-menu"): Promise<File | null> {
  const workspace = target !== "profile";
  if (workspace && !file.type.startsWith("image/")) throw new Error(t("workspace.iconFileRequired"));
  const title = workspace ? t("workspace.icon.title") : en() ? "Profile picture" : "Аватар";
  const dialog = document.createElement("dialog");
  dialog.className = workspace ? "ep-preview workspace-icon-crop" : "ep-preview avatar-crop";
  dialog.setAttribute("aria-label", title);
  const thumb = '<span class="crop-frame"><img alt="" draggable="false"></span>';
  dialog.innerHTML = `<form><h3>${title}</h3>
    <div class="avatar-crop-layout">
      <div class="avatar-crop-stage"><div class="crop-frame" tabindex="0" role="group" aria-label="${title}" aria-describedby="crop-hint"><img alt="" draggable="false"></div></div>
      <div class="avatar-crop-details"><strong>${t("imageCrop.preview")}</strong>
        <div class="avatar-crop-samples">${workspace ? `
          <figure>${thumb}<figcaption>${t("workspace.icon.default")}</figcaption></figure>
          <figure>${thumb}<figcaption>${t("workspace.icon.active")}</figcaption></figure>` : thumb + thumb}</div>
        ${cropControls()}
        ${workspace ? `<div class="workspace-crop-actions">
          <button type="button" class="ghost" data-crop-fit>${icon("maximize", {size:15})}${t("workspace.icon.fit")}</button>
          <button type="button" class="ghost" data-crop-reset aria-label="${t("chat.ui.reset")}" title="${t("chat.ui.reset")}">${icon("rewind", {size:15})}</button>
        </div>` : ""}
        <small id="crop-hint">${t("imageCrop.hint")}</small>
      </div></div>
    <p class="ep-preview-status" role="status"></p><footer>
      <button type="button" class="ghost">${t("common.cancel")}</button>
      <button type="submit" class="primary">${target === "workspace-menu" ? t("common.save") : t("imageCrop.apply")}</button>
    </footer></form>`;
  const url = URL.createObjectURL(file);
  try {
    const output = bindCrop(dialog, file, url, 512, true);
    try { await dialog.querySelector("img")!.decode(); }
    catch { throw new Error(t("imageCrop.invalid")); }
    document.body.append(dialog);
    dialog.onkeydown = event => {
      if (event.key === "Escape") event.stopPropagation();
    };
    dialog.showModal();
    return await new Promise<File | null>(resolve => {
      let result: File | null = null;
      dialog.onclose = () => resolve(result);
      dialog.querySelector<HTMLButtonElement>("footer .ghost")!.onclick = () => dialog.close();
      dialog.querySelector("form")!.onsubmit = async event => {
        event.preventDefault();
        const submit = dialog.querySelector<HTMLButtonElement>(".primary")!;
        if (submit.disabled) return;
        submit.disabled = true;
        try {
          const image = await output();
          if (!dialog.open) return;
          result = image;
          dialog.close();
        } catch (error) {
          dialog.querySelector("[role=status]")!.textContent =
            error instanceof Error && !(error instanceof DOMException) ? error.message : t("imageCrop.invalid");
        } finally { submit.disabled = false; }
      };
    });
  } finally {
    URL.revokeObjectURL(url);
    dialog.remove();
  }
}
