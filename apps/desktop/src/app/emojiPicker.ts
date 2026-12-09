import { chooseImageFile } from "./imageCrop";
import {bindCrop, cropControls} from "./imageCrop";
import {countryFlags, flagMarkup} from "./flags";
// Wave 2: emoji-picker для композера и реакций. Self-contained DOM
// (паттерн dialogs.ts/lightbox.ts) — собственный контейнер вне render()-цикла.
// Курируемый набор ~320 эмодзи в 8 категориях; полный Unicode (3,5k+) не
// нужен для MVP и раздул бы бандл. Поиск — по русским ключевым словам.
// Часто используемые эмодзи хранятся локально и отображаются первой секцией.
import { emojiImage, emojiToken } from "./emojiToken";
import { describeError } from "./errors";
import { icon } from "./icons";
import { escapeHtml } from "./util/html";

/** Максимум символов «своей реакции» (код-поинты). Совпадает с серверной проверкой. */
export const CUSTOM_REACTION_MAX = 24;

/** Проверка «своей реакции»: обрезка пробелов, длина в код-поинтах, без управляющих символов. */
export function checkCustomReaction(raw: string): { value: string; length: number; ok: boolean } {
  const value = raw.trim();
  const length = [...value].length;
  const hasControl = /[\u0000-\u001f\u007f]/.test(value);
  return { value, length, ok: length > 0 && length <= CUSTOM_REACTION_MAX && !hasControl };
}

export interface EmojiPickerOpts {
  /** Элемент, рядом с которым позиционируется popup (обычно кнопка). */
  anchor: HTMLElement;
  onPick: (emoji: string) => void;
  /** Закрывать ли popup после выбора (по умолчанию true). */
  closeOnPick?: boolean;
  /** Показать поле «своя реакция» (короткий текст вместо эмодзи). */
  allowCustom?: boolean;
  returnFocusOnEscape?: boolean;
  library?: EmojiLibrary;
}

export interface LibraryEmoji {
  mediaId: string;
  workspaceId: string;
  workspaceName: string;
  name: string;
}

export interface EmojiLibrary {
  load: () => Promise<LibraryEmoji[]>;
  destinations?: { id: string; name: string; color?: string }[];
  preferredWorkspaceId?: string;
  create?: (file: File, workspaceId: string) => Promise<LibraryEmoji>;
  serverIcon?: (id: string) => string | undefined;
  hydrate: (fragment: ParentNode) => void;
}

type EmojiEntry = [string, string, string?]; // [эмодзи, поисковые слова, ID загруженной картинки]

const CATEGORIES: { label: string; icon: string; items: EmojiEntry[] }[] = [
  {
    label: "Люди", icon: icon("smile"),
    items: [
      ["😀", "улыбка смех"], ["😄", "смех радость"], ["😁", "ухмылка зубы"], ["😆", "хохот"],
      ["😅", "смех пот неловко"], ["😂", "слёзы смех лол"], ["🤣", "катаюсь смех"], ["🙂", "улыбка"],
      ["😉", "подмигивание"], ["😊", "смущение радость"], ["😇", "ангел нимб"], ["🥰", "влюблён сердечки"],
      ["😍", "глаза сердечки любовь"], ["😘", "поцелуй"], ["😜", "язык подмигивание"], ["🤪", "безумный"],
      ["🤨", "бровь скепсис"], ["😎", "очки крутой"], ["🤓", "ботаник очки"], ["🥳", "праздник колпак"],
      ["😏", "ухмылка"], ["😒", "недовольство"], ["😞", "разочарование"], ["😔", "грусть"],
      ["😟", "беспокойство"], ["😕", "растерянность"], ["🙁", "грусть"], ["😣", "страдание"],
      ["😫", "усталость"], ["🥺", "умоляю глаза"], ["😢", "плач слеза"], ["😭", "рыдание"],
      ["😤", "пар злость"], ["😠", "злость"], ["😡", "ярость красный"], ["🤬", "мат ругань"],
      ["🤯", "взрыв мозга"], ["😳", "смущение румянец"], ["🥶", "холод мороз"], ["😱", "ужас крик"],
      ["😨", "страх"], ["🤔", "думаю размышление"], ["🤫", "тишина секрет"], ["🤭", "хихикаю ладонь"],
      ["😐", "нейтральный"], ["😑", "без эмоций"], ["🙄", "закатил глаза"], ["😬", "гримаса"],
      ["😴", "сон сплю"], ["🤤", "слюни"], ["😪", "сонный"], ["😷", "маска болезнь"],
      ["🤒", "температура болезнь"], ["🤕", "травма бинт"], ["🤢", "тошнота"], ["🤮", "рвота"],
      ["🥴", "пьяный головокружение"], ["😵", "оглушён"], ["🤠", "ковбой"], ["🥸", "маскировка усы"],
      ["😈", "чёрт рожки"], ["💀", "череп смерть"], ["🤡", "клоун"], ["👻", "призрак"],
      ["👽", "пришелец"], ["🤖", "робот"], ["💩", "какашка"], ["😺", "кот улыбка"],
      ["👍", "палец вверх лайк"], ["👎", "палец вниз дизлайк"], ["👌", "ок окей"], ["✌️", "победа мир"],
      ["🤞", "скрещенные пальцы удача"], ["🤟", "люблю тебя жест"], ["🤘", "рок коза"], ["🤙", "позвони шака"],
      ["👈", "указывает влево"], ["👉", "указывает вправо"], ["👆", "указывает вверх"], ["👇", "указывает вниз"],
      ["☝️", "внимание палец"], ["✋", "ладонь стоп"], ["🤚", "тыльная сторона"], ["🖐️", "пять пальцев"],
      ["🖖", "вулканский салют спок"], ["👋", "привет пока машет"], ["🤝", "рукопожатие сделка"], ["🙏", "спасибо мольба"],
      ["✊", "кулак"], ["👊", "удар кулак бро"], ["🤛", "кулак влево"], ["🤜", "кулак вправо"],
      ["👏", "аплодисменты хлопки"], ["🙌", "руки вверх ура"], ["👐", "открытые ладони"], ["🤲", "ладони вместе"],
      ["💪", "бицепс сила"], ["🦾", "механическая рука"], ["✍️", "пишет рука"], ["🤳", "селфи"],
      ["💅", "маникюр ногти"], ["👂", "ухо слушаю"], ["👀", "глаза смотрю"], ["👁️", "глаз"],
      ["🧠", "мозг"], ["🦷", "зуб"], ["👅", "язык"], ["👄", "губы"],
      ["🗣️", "говорит голова"], ["👤", "силуэт"], ["🚶", "идёт пешеход"], ["🏃", "бежит бегун"],
      ["🧍", "стоит"], ["🤷", "пожимает плечами хз"], ["🤦", "фейспалм рука лицо"], ["💁", "информация жест"]
    ]
  },
  {
    label: "Природа", icon: icon("leaf"),
    items: [
      ["🐶", "собака щенок"], ["🐱", "кошка кот"], ["🐭", "мышь"], ["🐹", "хомяк"],
      ["🐰", "кролик заяц"], ["🦊", "лиса"], ["🐻", "медведь"], ["🐼", "панда"],
      ["🐨", "коала"], ["🐯", "тигр"], ["🦁", "лев"], ["🐮", "корова"],
      ["🐷", "свинья"], ["🐸", "лягушка"], ["🐵", "обезьяна"], ["🐔", "курица"],
      ["🐧", "пингвин"], ["🐦", "птица"], ["🦅", "орёл"], ["🦉", "сова"],
      ["🐺", "волк"], ["🐗", "кабан"], ["🐴", "лошадь конь"], ["🦄", "единорог"],
      ["🐝", "пчела"], ["🦋", "бабочка"], ["🐌", "улитка"], ["🐞", "божья коровка"],
      ["🐢", "черепаха"], ["🐍", "змея"], ["🦖", "динозавр тирекс"], ["🐙", "осьминог"],
      ["🦀", "краб"], ["🐠", "рыба"], ["🐬", "дельфин"], ["🐳", "кит"],
      ["🌵", "кактус"], ["🌲", "ель ёлка"], ["🌴", "пальма"], ["🍀", "клевер удача"],
      ["🌿", "трава зелень"], ["🍁", "клён осень"], ["🌸", "сакура цветок"], ["🌹", "роза"],
      ["🌻", "подсолнух"], ["🌙", "луна месяц"], ["⭐", "звезда"], ["🌈", "радуга"],
      ["☀️", "солнце"], ["⛅", "облака"], ["🌧️", "дождь"], ["⛈️", "гроза"],
      ["❄️", "снежинка снег"], ["🔥", "огонь пламя"], ["💧", "капля вода"], ["🌊", "волна море"]
    ]
  },
  {
    label: "Еда и напитки", icon: icon("cup"),
    items: [
      ["🍎", "яблоко"], ["🍌", "банан"], ["🍉", "арбуз"], ["🍇", "виноград"],
      ["🍓", "клубника"], ["🍒", "вишня"], ["🍑", "персик"], ["🍍", "ананас"],
      ["🥝", "киви"], ["🍅", "помидор"], ["🥑", "авокадо"], ["🥕", "морковь"],
      ["🌽", "кукуруза"], ["🥔", "картошка"], ["🍞", "хлеб"], ["🥐", "круассан"],
      ["🥞", "блины"], ["🧀", "сыр"], ["🍖", "мясо"], ["🍗", "курица ножка"],
      ["🥓", "бекон"], ["🍔", "бургер"], ["🍟", "картошка фри"], ["🍕", "пицца"],
      ["🌭", "хот-дог"], ["🌮", "тако"], ["🥪", "сэндвич"], ["🍜", "лапша рамен"],
      ["🍝", "паста спагетти"], ["🍣", "суши"], ["🍤", "креветка"], ["🥟", "пельмени"],
      ["🍚", "рис"], ["🍳", "яичница"], ["🥗", "салат"], ["🍿", "попкорн"],
      ["🍦", "мороженое"], ["🍩", "пончик"], ["🍪", "печенье"], ["🎂", "торт день рождения"],
      ["🍰", "кусок торта"], ["🍫", "шоколад"], ["🍬", "конфета"], ["☕", "кофе чай"],
      ["🍵", "зелёный чай"], ["🥤", "стакан напиток"], ["🍺", "пиво"], ["🍷", "вино"],
      ["🥂", "бокалы тост"], ["🍾", "шампанское"], ["🧊", "лёд"], ["🍋", "лимон"]
    ]
  },
  {
    label: "Виды деятельности", icon: icon("trophy"),
    items: [
      ["⚽", "футбол мяч"], ["🏀", "баскетбол"], ["🏈", "американский футбол"], ["⚾", "бейсбол"],
      ["🎾", "теннис"], ["🏐", "волейбол"], ["🏓", "пинг-понг настольный"], ["🏸", "бадминтон"],
      ["🥊", "бокс перчатка"], ["🥋", "карате кимоно"], ["⛸️", "коньки"], ["🎿", "лыжи"],
      ["🛹", "скейт"], ["🚴", "велосипед"], ["🏋️", "штанга зал качалка"], ["🤸", "акробатика"],
      ["🏊", "плавание"], ["🧗", "скалолазание"], ["🏆", "кубок победа"], ["🥇", "золото первое"],
      ["🥈", "серебро второе"], ["🥉", "бронза третье"], ["🏅", "медаль"], ["🎖️", "военная медаль"],
      ["🎮", "геймпад игры"], ["🕹️", "джойстик аркада"], ["🎲", "кубик кости"], ["♟️", "шахматы пешка"],
      ["🧩", "пазл"], ["🎯", "дартс цель"], ["🎳", "боулинг"], ["🎰", "слот казино"],
      ["🎻", "скрипка"], ["🎸", "гитара"], ["🎹", "пианино клавиши"], ["🥁", "барабаны"],
      ["🎤", "микрофон вокал"], ["🎧", "наушники"], ["🎷", "саксофон"], ["🎺", "труба"],
      ["🎨", "палитра рисование"], ["🎬", "хлопушка кино"], ["🎭", "театр маски"], ["🎪", "цирк шатёр"],
      ["🎟️", "билет"], ["🎉", "праздник хлопушка конфетти"], ["🎊", "конфетти шар"], ["🎈", "шарик"]
    ]
  },
  {
    label: "Путешествия", icon: icon("compass"),
    items: [
      ["🚗", "машина авто"], ["🚕", "такси"], ["🚌", "автобус"], ["🚎", "троллейбус"],
      ["🏎️", "гоночная формула"], ["🚓", "полиция машина"], ["🚑", "скорая"], ["🚒", "пожарная"],
      ["🚚", "грузовик"], ["🚜", "трактор"], ["🛵", "скутер мопед"], ["🏍️", "мотоцикл"],
      ["🚲", "велосипед"], ["🛴", "самокат"], ["🚂", "паровоз поезд"], ["🚆", "поезд"],
      ["🚇", "метро"], ["🚊", "трамвай"], ["✈️", "самолёт"], ["🛫", "взлёт"],
      ["🚀", "ракета космос"], ["🛸", "нло тарелка"], ["🚁", "вертолёт"], ["⛵", "парусник яхта"],
      ["🚢", "корабль"], ["⚓", "якорь"], ["🗺️", "карта"], ["🧭", "компас"],
      ["🏔️", "гора снег"], ["🌋", "вулкан"], ["🏕️", "кемпинг палатка"], ["🏖️", "пляж"],
      ["🏝️", "остров"], ["🏙️", "город"], ["🌃", "ночной город"], ["🌅", "рассвет"],
      ["🌇", "закат"], ["🗽", "статуя свободы"], ["🗼", "башня"], ["🏰", "замок"],
      ["⛪", "церковь"], ["🕌", "мечеть"], ["🏠", "дом"], ["🏢", "офис здание"]
    ]
  },
  {
    label: "Объекты", icon: icon("bulb"),
    items: [
      ["⌚", "часы"], ["📱", "телефон смартфон"], ["💻", "ноутбук"], ["⌨️", "клавиатура"],
      ["🖥️", "монитор компьютер"], ["🖨️", "принтер"], ["🖱️", "мышь компьютерная"], ["💾", "дискета сохранить"],
      ["💿", "диск cd"], ["📀", "dvd"], ["📷", "фотоаппарат камера"], ["🎥", "видеокамера"],
      ["📺", "телевизор"], ["📻", "радио"], ["🎙️", "студийный микрофон"], ["⏰", "будильник"],
      ["🕰️", "каминные часы"], ["⌛", "песочные часы"], ["🔋", "батарейка"], ["🔌", "вилка розетка"],
      ["💡", "лампочка идея"], ["🔦", "фонарик"], ["🕯️", "свеча"], ["🛢️", "бочка"],
      ["💵", "доллары деньги"], ["💰", "мешок денег"], ["💳", "карта банковская"], ["💎", "бриллиант алмаз"],
      ["⚖️", "весы справедливость"], ["🔧", "гаечный ключ"], ["🔨", "молоток"], ["⚙️", "шестерня настройки"],
      ["🔩", "болт гайка"], ["🧲", "магнит"], ["🔫", "пистолет"], ["💣", "бомба"],
      ["🔪", "нож"], ["🗡️", "кинжал меч"], ["🛡️", "щит"], ["🚬", "сигарета"],
      ["🔑", "ключ"], ["🗝️", "старый ключ"], ["🚪", "дверь"], ["🛏️", "кровать"],
      ["🛋️", "диван"], ["🚽", "туалет"], ["🚿", "душ"], ["🛁", "ванна"],
      ["📦", "коробка посылка"], ["📫", "почтовый ящик"], ["📜", "свиток"], ["📌", "кнопка пин"],
      ["📎", "скрепка"], ["✂️", "ножницы"], ["🖊️", "ручка"], ["📝", "заметка карандаш"]
    ]
  },
  {
    label: "Символы", icon: icon("heart"),
    items: [
      ["❤️", "сердце красное любовь"], ["🧡", "оранжевое сердце"], ["💛", "жёлтое сердце"], ["💚", "зелёное сердце"],
      ["💙", "синее сердце"], ["💜", "фиолетовое сердце"], ["🖤", "чёрное сердце"], ["🤍", "белое сердце"],
      ["💔", "разбитое сердце"], ["❣️", "сердце восклицание"], ["💕", "два сердца"], ["💞", "сердца кружатся"],
      ["💯", "сто процентов"], ["💢", "злость символ"], ["💥", "взрыв бум"], ["💫", "головокружение звёзды"],
      ["💦", "капли пот"], ["💨", "дым ветер"], ["🕳️", "дыра"], ["💬", "сообщение пузырь"],
      ["🗨️", "реплика"], ["💭", "мысль облако"], ["♨️", "горячие источники"], ["✅", "галочка да"],
      ["❌", "крестик нет"], ["❓", "вопрос"], ["❗", "восклицание"], ["⚠️", "предупреждение"],
      ["🚫", "запрещено"], ["♻️", "переработка"], ["⚜️", "лилия"], ["🔱", "трезубец"],
      ["📛", "бейдж имя"], ["🔰", "новичок"], ["⭕", "круг"], ["🛑", "стоп знак"],
      ["💤", "сон zzz"], ["♠️", "пики"], ["♥️", "червы"], ["♦️", "бубны"],
      ["♣️", "трефы"], ["🃏", "джокер"], ["🀄", "маджонг"], ["🕐", "час времени"],
      ["➕", "плюс"], ["➖", "минус"], ["➗", "деление"], ["✖️", "умножение"],
      ["♾️", "бесконечность"], ["🔞", "18 плюс"], ["☢️", "радиация"], ["☣️", "биоопасность"]
    ]
  },
  {
    label: "Флаги", icon: icon("flag"), items: [
      ...countryFlags, ["🏳️", "белый флаг"], ["🏴", "чёрный флаг"], ["🏳️‍🌈", "радужный флаг"],
    ],
  },
];

const RECENT_KEY = "cirvo:recent-emoji";
const FREQUENCY_KEY = "cirvo:emoji-frequency";
const RECENT_CAP = 24;

function loadRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string").slice(0, RECENT_CAP) : [];
  } catch {
    return [];
  }
}

function pushRecent(emoji: string): void {
  try {
    const counts = loadFrequency();
    counts[emoji] = (counts[emoji] ?? 0) + 1;
    localStorage.setItem(FREQUENCY_KEY, JSON.stringify(counts));
    const next = [emoji, ...loadRecent().filter((e) => e !== emoji)].slice(0, RECENT_CAP);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* localStorage недоступен — recently просто не работает */
  }
}

function loadFrequency(): Record<string, number> {
  try {
    const value = JSON.parse(localStorage.getItem(FREQUENCY_KEY) ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* счётчик можно восстановить по новым выборам */ }
  return {};
}

function frequentEmoji(custom: EmojiEntry[]): EmojiEntry[] {
  const entries = new Map([...CATEGORIES.flatMap((category) => category.items), ...custom].map((item) => [item[0], item]));
  const counts = loadFrequency();
  return [...new Set([...loadRecent(), ...Object.keys(counts), "👍", "😂", "❤️", "🔥", "👀", "😄", "👋", "🤔"])]
    .filter((emoji) => entries.has(emoji))
    .sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0))
    .slice(0, RECENT_CAP)
    .map((emoji) => entries.get(emoji)!);
}

let containerEl: HTMLDivElement | null = null;
let outsideHandler: ((ev: MouseEvent) => void) | null = null;
let keyHandler: ((ev: KeyboardEvent) => void) | null = null;
let pickerImages: IntersectionObserver | null = null;
let previewUrl: string | null = null;

function releasePreviewImage(): void {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
}

function ensureContainer(): HTMLDivElement {
  if (containerEl && document.body.contains(containerEl)) return containerEl;
  containerEl = document.createElement("div");
  containerEl.id = "cirvo-emoji-picker";
  document.body.appendChild(containerEl);
  return containerEl;
}

export function closeEmojiPicker(): void {
  releasePreviewImage();
  pickerImages?.disconnect();
  pickerImages = null;
  if (outsideHandler) {
    document.removeEventListener("mousedown", outsideHandler, true);
    outsideHandler = null;
  }
  if (keyHandler) {
    window.removeEventListener("keydown", keyHandler, true);
    keyHandler = null;
  }
  containerEl?.replaceChildren();
}

export function isEmojiPickerOpen(): boolean {
  return !!containerEl && containerEl.childElementCount > 0;
}

function previewEmojiFile(root: HTMLElement, file: File, library: EmojiLibrary, onCreated: (item: LibraryEmoji) => void): void {
  const destinations = library.destinations ?? [];
  const create = library.create;
  if (!create || !destinations.length) return;
  const url = URL.createObjectURL(file);
  previewUrl = url;
  const dialog = document.createElement("dialog");
  dialog.className = "ep-preview";
  dialog.setAttribute("aria-labelledby", "ep-preview-title");
  dialog.innerHTML = `
    <form>
      <header class="ep-preview-head"><h2 id="ep-preview-title" tabindex="-1">Предпросмотр эмодзи</h2></header>
      <div class="ep-preview-content">
        <figure class="ep-preview-canvas crop-frame"><img class="ep-preview-image" draggable="false" alt="Выбранное изображение"></figure>
        <div class="ep-preview-details">
          ${cropControls()}<div class="ep-preview-samples">
            <figure><div><span class="ep-preview-reaction"><span class="crop-frame crop-mini"><img alt=""></span>1</span></div><figcaption>Реакция</figcaption></figure>
            <figure><div><span class="crop-frame crop-mini"><img alt=""></span></div><figcaption>В сообщении</figcaption></figure>
          </div>
          <label for="ep-preview-channel">Сервер</label>
          <select id="ep-preview-channel" name="workspace">${destinations.map((item) =>
            `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("")}</select>
        </div>
      </div>
      <p class="ep-preview-status" role="status"></p>
      <footer><button type="button" class="ghost">Отмена</button><button type="submit" class="primary">Готово</button></footer>
    </form>`;
  root.appendChild(dialog);
  const form = dialog.querySelector("form")!;
  const status = form.querySelector<HTMLElement>("[role=status]")!;
  const channel = form.querySelector("select")!;
  const cancel = form.querySelector<HTMLButtonElement>('[type="button"]')!;
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const preferred = destinations.find((item) => item.id === library.preferredWorkspaceId);
  if (preferred) channel.value = preferred.id;
  form.querySelector<HTMLImageElement>(".ep-preview-image")!.alt = file.name;
  const output = bindCrop(form, file, url, 192, false);
  let saving = false;
  dialog.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    if (previewUrl === url) releasePreviewImage();
    dialog.remove();
  }, {once: true});
  cancel.addEventListener("click", () => dialog.close());
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving) return;
    saving = true;
    submit.disabled = cancel.disabled = channel.disabled = true;
    status.textContent = "Загружаем эмодзи…";
    try {
      const item = await create(await output(), channel.value);
      if (!dialog.isConnected) return;
      dialog.close();
      onCreated(item);
    } catch (error) {
      status.textContent = describeError(error);
      submit.disabled = cancel.disabled = channel.disabled = false;
      submit.focus();
    } finally {
      saving = false;
    }
  });
  dialog.showModal();
  dialog.querySelector<HTMLElement>("h2")!.focus();
}

export function openEmojiPicker(opts: EmojiPickerOpts): void {
  // Повторный клик по той же кнопке — toggle.
  if (isEmojiPickerOpen()) {
    closeEmojiPicker();
    return;
  }
  const root = ensureContainer();
  const library = opts.library;
  const customHtml = opts.allowCustom
    ? `<form class="ep-custom" autocomplete="off">
         <input class="ep-custom-input" type="text" maxlength="${CUSTOM_REACTION_MAX * 2}" placeholder="Своя реакция, до ${CUSTOM_REACTION_MAX} символов" aria-label="Своя реакция" />
         <button class="ep-custom-btn" type="submit" disabled>Добавить</button>
         <div class="ep-custom-error" aria-live="polite"></div>
       </form>`
    : "";
  root.innerHTML = `
    <div class="ep-card" role="dialog" aria-label="Выбор эмодзи">
      <div class="ep-toolbar">
        <label class="ep-search-field">${icon("search", {size: 15})}<input class="ep-search" type="search" placeholder="Поиск эмодзи…" aria-label="Поиск эмодзи" /></label>
        ${library?.create ? `<button ${library.destinations?.length ? "" : "hidden"} class="ep-upload-toggle" type="button">${icon("plus", {size: 15})}Добавить эмодзи</button>` : ""}
      </div>
      <p class="ep-library-status" role="status" hidden></p>
      <div class="ep-layout">
        <nav class="ep-categories" aria-label="Категории эмодзи"></nav>
        <div class="ep-body"></div>
      </div>
      ${customHtml}
    </div>
  `;
  const card = root.querySelector<HTMLDivElement>(".ep-card")!;
  card.classList.toggle("has-custom", !!opts.allowCustom);
  const search = root.querySelector<HTMLInputElement>(".ep-search")!;
  const body = root.querySelector<HTMLDivElement>(".ep-body")!;
  const nav = card.querySelector<HTMLElement>(".ep-categories")!;
  if (library && typeof IntersectionObserver !== "undefined") {
    pickerImages = new IntersectionObserver((entries, observer) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        library.hydrate(entry.target);
      }
    }, {root: card});
  }
  const hydrate = (fragment: HTMLElement) => {
    if (!pickerImages) {
      library?.hydrate(fragment);
      return;
    }
    fragment.querySelectorAll("[data-emoji-media], [data-server-icon]").forEach((slot) => pickerImages?.observe(slot));
  };
  let customGroups: {id: string; label: string; icon: string; items: EmojiEntry[]}[] = [];
  let libraryItems: LibraryEmoji[] = [];
  let selectedGroupId: string | null = null;

  // Позиционирование: над якорем, клампим в окно.
  const rect = opts.anchor.getBoundingClientRect();
  const cardW = card.offsetWidth;
  const cardH = card.offsetHeight;
  const left = Math.max(8, Math.min(rect.right - cardW, window.innerWidth - cardW - 8));
  let top = rect.top - cardH - 8;
  if (top < 8) top = Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - cardH - 8));
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;

  const renderSections = (query: string) => {
    const q = query.trim().toLowerCase();
    const parts: string[] = [];
    const renderGrid = (items: EmojiEntry[]) =>
      `<div class="ep-grid">${items
        .map(([e, label, mediaId]) => `<button class="ep-emoji" data-emoji="${escapeHtml(e)}" type="button" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${mediaId ? emojiImage(mediaId, label) : /^\p{Regional_Indicator}{2}$/u.test(e) ? flagMarkup(e) : escapeHtml(e)}</button>`)
        .join("")}</div>`;
    const categories = [...customGroups, ...CATEGORIES];
    if (!q) {
      const sections = [{ label: "Часто используемые", items: frequentEmoji(customGroups.flatMap((group) => group.items)) }, ...categories];
      sections.forEach((cat, index) => {
        if (selectedGroupId && customGroups[index - 1]?.id !== selectedGroupId) return;
        parts.push(`<section data-emoji-section="${index}"><h4 class="ep-section-title">${escapeHtml(cat.label)}</h4>${renderGrid(cat.items)}</section>`);
      });
    } else {
      const hits: EmojiEntry[] = [];
      for (const cat of categories) {
        for (const entry of cat.items) {
          if (entry[0] === q || entry[1].toLowerCase().includes(q)) hits.push(entry);
          if (hits.length >= 64) break;
        }
        if (hits.length >= 64) break;
      }
      parts.push(
        hits.length > 0
          ? renderGrid(hits)
          : `<div class="ep-empty">Ничего не найдено</div>`
      );
    }
    body.querySelectorAll("[data-emoji-media], [data-server-icon]").forEach((slot) => pickerImages?.unobserve(slot));
    body.innerHTML = parts.join("");
    body.scrollTop = 0;
    hydrate(body);
  };
  const syncLibrary = () => {
    const groups = new Map<string, typeof customGroups[number]>();
    for (const item of libraryItems) {
      let group = groups.get(item.workspaceId);
      if (!group) {
        const media = library?.serverIcon?.(item.workspaceId);
        const initial = escapeHtml(item.workspaceName.slice(0, 1));
        group = {id: item.workspaceId, label: item.workspaceName,
          icon: `<span class="ep-server-icon"${media ? ` data-server-icon="${escapeHtml(media)}"` : ""}>${initial}</span>`, items: []};
        groups.set(item.workspaceId, group);
      }
      group.items.push([emojiToken(item.mediaId), item.name, item.mediaId]);
    }
    customGroups = [...groups.values()];
    const sections = [{label: "Часто используемые", icon: icon("clock")}, ...customGroups, ...CATEGORIES];
    const currentIndex = selectedGroupId ? customGroups.findIndex((g) => g.id === selectedGroupId) + 1 : 0;
    nav.querySelectorAll("[data-emoji-media], [data-server-icon]").forEach((slot) => pickerImages?.unobserve(slot));
    nav.innerHTML = sections.map((cat, index) =>
      `<button type="button" class="ep-category" data-category="${index}" ${index === currentIndex && !search.value ? 'aria-current="true"' : ""} aria-label="${escapeHtml(cat.label)}" title="${escapeHtml(cat.label)}">${cat.icon}</button>`).join("");
    hydrate(nav);
    const scroll = body.scrollTop;
    renderSections(search.value);
    body.scrollTop = scroll;
  };
  syncLibrary();
  void library?.load().then((items) => {
    if (!card.isConnected) return;
    const uploadButton = card.querySelector<HTMLButtonElement>(".ep-upload-toggle");
    if (uploadButton) uploadButton.hidden = !library.destinations?.length;
    libraryItems = [...new Map([...items, ...libraryItems].map((item) => [item.mediaId, item])).values()];
    syncLibrary();
  }).catch(() => {
    const status = card.querySelector<HTMLElement>(".ep-library-status")!;
    status.hidden = false;
    status.textContent = "Не удалось загрузить эмодзи сервера";
  });

  const uploadToggle = card.querySelector<HTMLButtonElement>(".ep-upload-toggle");
  if (uploadToggle && library) {
    uploadToggle.addEventListener("click", async () => {
      let selected: File | null;
      try { selected = await chooseImageFile(true); }
      catch (error) {
        const status = card.querySelector<HTMLElement>(".ep-library-status")!;
        status.hidden = false;
        status.textContent = error instanceof Error ? error.message : String(error);
        return;
      }
      if (!card.isConnected) return;
      if (!selected) return;
      previewEmojiFile(root, selected, library, (item) => {
        libraryItems = [...libraryItems.filter((existing) => existing.mediaId !== item.mediaId), item];
        selectedGroupId = item.workspaceId;
        search.value = "";
        syncLibrary();
        body.querySelector<HTMLButtonElement>(`[data-emoji="${CSS.escape(emojiToken(item.mediaId))}"]`)?.focus();
      });
    });
  }

  card.querySelector(".ep-categories")?.addEventListener("click", (event) => {
    const category = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-category]");
    if (!category) return;
    search.value = "";
    selectedGroupId = customGroups[Number(category.dataset.category) - 1]?.id ?? null;
    renderSections("");
    const section = body.querySelector<HTMLElement>(`[data-emoji-section="${category.dataset.category}"]`);
    if (section) {
      nav.querySelector('[aria-current="true"]')?.removeAttribute("aria-current");
      category.setAttribute("aria-current", "true");
      body.scrollTop += section.getBoundingClientRect().top - body.getBoundingClientRect().top;
    }
  });
  search.addEventListener("input", () => {
    selectedGroupId = null;
    nav.querySelector("[aria-current]")?.removeAttribute("aria-current");
    if (!search.value) nav.querySelector("button")?.setAttribute("aria-current", "true");
    renderSections(search.value);
  });
  // Фокус в поиск сразу — Discord-pattern.
  requestAnimationFrame(() => search.focus());

  body.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".ep-emoji");
    if (!btn?.dataset.emoji) return;
    pushRecent(btn.dataset.emoji);
    opts.onPick(btn.dataset.emoji);
    if (opts.closeOnPick !== false) closeEmojiPicker();
  });

  const customForm = root.querySelector<HTMLFormElement>(".ep-custom");
  if (customForm) {
    const input = customForm.querySelector<HTMLInputElement>(".ep-custom-input")!;
    const submit = customForm.querySelector<HTMLButtonElement>(".ep-custom-btn")!;
    const errorEl = customForm.querySelector<HTMLDivElement>(".ep-custom-error")!;
    const syncCustom = () => {
      const checked = checkCustomReaction(input.value);
      submit.disabled = checked.length === 0;
      errorEl.textContent =
        checked.length > CUSTOM_REACTION_MAX
          ? `Не больше ${CUSTOM_REACTION_MAX} символов (сейчас ${checked.length})`
          : "";
    };
    input.addEventListener("input", syncCustom);
    customForm.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const checked = checkCustomReaction(input.value);
      if (!checked.ok) {
        syncCustom();
        return;
      }
      // Свой текст в «недавние» не пишем: там только эмодзи.
      opts.onPick(checked.value);
      if (opts.closeOnPick !== false) closeEmojiPicker();
    });
  }

  outsideHandler = (ev) => {
    const t = ev.target as HTMLElement;
    if (!root.querySelector("dialog[open]") && !card.contains(t) && t !== opts.anchor && !opts.anchor.contains(t)) {
      closeEmojiPicker();
    }
  };
  document.addEventListener("mousedown", outsideHandler, true);

  keyHandler = (ev) => {
    if (ev.key === "Escape") {
      ev.stopPropagation();
      if (root.querySelector("dialog[open]")) return;
      closeEmojiPicker();
      if (opts.returnFocusOnEscape) opts.anchor.focus();
    }
  };
  window.addEventListener("keydown", keyHandler, true);
}
