// Wave 2: emoji-picker для композера и реакций. Self-contained DOM
// (паттерн dialogs.ts/lightbox.ts) — собственный контейнер вне render()-цикла.
// Курируемый набор ~320 эмодзи в 8 категориях; полный Unicode (3,5k+) не
// нужен для MVP и раздул бы бандл. Поиск — по русским ключевым словам.
// Recently-used — localStorage, до 24 штук, рисуется первой секцией.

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
}

type EmojiEntry = [string, string]; // [emoji, ключевые слова для поиска]

const CATEGORIES: { label: string; items: EmojiEntry[] }[] = [
  {
    label: "Смайлы",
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
      ["👽", "пришелец"], ["🤖", "робот"], ["💩", "какашка"], ["😺", "кот улыбка"]
    ]
  },
  {
    label: "Жесты и люди",
    items: [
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
    label: "Природа",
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
    label: "Еда",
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
    label: "Активности",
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
    label: "Путешествия",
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
    label: "Предметы",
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
    label: "Символы",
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
  }
];

const RECENT_KEY = "cirvo:recent-emoji";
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
    const next = [emoji, ...loadRecent().filter((e) => e !== emoji)].slice(0, RECENT_CAP);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* localStorage недоступен — recently просто не работает */
  }
}

let containerEl: HTMLDivElement | null = null;
let outsideHandler: ((ev: MouseEvent) => void) | null = null;
let keyHandler: ((ev: KeyboardEvent) => void) | null = null;

function ensureContainer(): HTMLDivElement {
  if (containerEl && document.body.contains(containerEl)) return containerEl;
  containerEl = document.createElement("div");
  containerEl.id = "cirvo-emoji-picker";
  document.body.appendChild(containerEl);
  return containerEl;
}

export function closeEmojiPicker(): void {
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

export function openEmojiPicker(opts: EmojiPickerOpts): void {
  // Повторный клик по той же кнопке — toggle.
  if (isEmojiPickerOpen()) {
    closeEmojiPicker();
    return;
  }
  const root = ensureContainer();
  const customHtml = opts.allowCustom
    ? `<form class="ep-custom" autocomplete="off">
         <input class="ep-custom-input" type="text" maxlength="${CUSTOM_REACTION_MAX * 2}" placeholder="Своя реакция, до ${CUSTOM_REACTION_MAX} символов" aria-label="Своя реакция" />
         <button class="ep-custom-btn" type="submit" disabled>Добавить</button>
         <div class="ep-custom-error" aria-live="polite"></div>
       </form>`
    : "";
  root.innerHTML = `
    <div class="ep-card" role="dialog" aria-label="Выбор эмодзи">
      <input class="ep-search" type="text" placeholder="Поиск эмодзи…" />
      <div class="ep-body"></div>
      ${customHtml}
    </div>
  `;
  const card = root.querySelector<HTMLDivElement>(".ep-card")!;
  card.classList.toggle("has-custom", !!opts.allowCustom);
  const search = root.querySelector<HTMLInputElement>(".ep-search")!;
  const body = root.querySelector<HTMLDivElement>(".ep-body")!;

  // Позиционирование: над якорем, клампим в окно.
  const rect = opts.anchor.getBoundingClientRect();
  const cardW = 332;
  const cardH = opts.allowCustom ? 432 : 384;
  let left = Math.min(Math.max(8, rect.left), window.innerWidth - cardW - 8);
  let top = rect.top - cardH - 8;
  if (top < 8) top = Math.min(rect.bottom + 8, window.innerHeight - cardH - 8);
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;

  const renderSections = (query: string) => {
    const q = query.trim().toLowerCase();
    const parts: string[] = [];
    const renderGrid = (items: EmojiEntry[]) =>
      `<div class="ep-grid">${items
        .map(([e]) => `<button class="ep-emoji" data-emoji="${e}" type="button">${e}</button>`)
        .join("")}</div>`;
    if (!q) {
      const recent = loadRecent();
      if (recent.length > 0) {
        parts.push(`<div class="ep-section-title">Недавние</div>`);
        parts.push(renderGrid(recent.map((e) => [e, ""] as EmojiEntry)));
      }
      for (const cat of CATEGORIES) {
        parts.push(`<div class="ep-section-title">${cat.label}</div>`);
        parts.push(renderGrid(cat.items));
      }
    } else {
      const hits: EmojiEntry[] = [];
      for (const cat of CATEGORIES) {
        for (const entry of cat.items) {
          if (entry[1].toLowerCase().includes(q)) hits.push(entry);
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
    body.innerHTML = parts.join("");
  };
  renderSections("");

  search.addEventListener("input", () => renderSections(search.value));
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
    if (!card.contains(t) && t !== opts.anchor && !opts.anchor.contains(t)) {
      closeEmojiPicker();
    }
  };
  document.addEventListener("mousedown", outsideHandler, true);

  keyHandler = (ev) => {
    if (ev.key === "Escape") {
      ev.stopPropagation();
      closeEmojiPicker();
      if (opts.returnFocusOnEscape) opts.anchor.focus();
    }
  };
  window.addEventListener("keydown", keyHandler, true);
}
