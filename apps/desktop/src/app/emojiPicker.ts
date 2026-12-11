import { getLocale, t, type Locale } from "./i18n";
import { chooseImageFile } from "./imageCrop";
import {bindCrop, cropControls} from "./imageCrop";
import {countryFlags, flagMarkup} from "./flags";
// Wave 2: emoji-picker для композера и реакций. Self-contained DOM
// (паттерн dialogs.ts/lightbox.ts) — собственный контейнер вне render()-цикла.
// Поиск по стандартным эмодзи использует ключевые слова выбранного языка.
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

type EmojiCategory = { label: string; icon: string; items: EmojiEntry[] };

function standardCategories(locale: Locale): EmojiCategory[] {
  const entry = (emoji: string, ru: string, en: string): EmojiEntry => [emoji, locale === "ru" ? ru : en];
  return [
    {
      label: t("emoji.people"), icon: icon("smile"),
      items: [
        entry("😀", "улыбка смех", "smile grin happy"), entry("😄", "смех радость", "laughing smile"), entry("😁", "ухмылка зубы", "grin teeth"), entry("😆", "хохот", "laugh squint"),
        entry("😅", "смех пот неловко", "nervous laugh sweat"), entry("😂", "слёзы смех лол", "tears of joy laughing lol"), entry("🤣", "катаюсь смех", "rolling on the floor laughing"), entry("🙂", "улыбка", "slight smile"),
        entry("😉", "подмигивание", "wink"), entry("😊", "смущение радость", "blushing smile"), entry("😇", "ангел нимб", "angel halo"), entry("🥰", "влюблён сердечки", "smiling face with hearts"),
        entry("😍", "глаза сердечки любовь", "heart eyes love"), entry("😘", "поцелуй", "blowing a kiss"), entry("😜", "язык подмигивание", "winking tongue"), entry("🤪", "безумный", "zany face"),
        entry("🤨", "бровь скепсис", "raised eyebrow"), entry("😎", "очки крутой", "sunglasses cool"), entry("🤓", "ботаник очки", "nerd glasses"), entry("🥳", "праздник колпак", "party birthday"),
        entry("😏", "ухмылка", "smirk"), entry("😒", "недовольство", "unamused"), entry("😞", "разочарование", "disappointed"), entry("😔", "грусть", "pensive sad"),
        entry("😟", "беспокойство", "worried"), entry("😕", "растерянность", "confused"), entry("🙁", "грусть", "frown sad"), entry("😣", "страдание", "persevering face"),
        entry("😫", "усталость", "tired"), entry("🥺", "умоляю глаза", "pleading eyes"), entry("😢", "плач слеза", "cry tear"), entry("😭", "рыдание", "sobbing"),
        entry("😤", "пар злость", "steam from nose"), entry("😠", "злость", "angry"), entry("😡", "ярость красный", "red angry face"), entry("🤬", "мат ругань", "swearing"),
        entry("🤯", "взрыв мозга", "mind blown"), entry("😳", "смущение румянец", "flushed"), entry("🥶", "холод мороз", "cold freezing"), entry("😱", "ужас крик", "screaming fear"),
        entry("😨", "страх", "afraid"), entry("🤔", "думаю размышление", "thinking"), entry("🤫", "тишина секрет", "shushing quiet"), entry("🤭", "хихикаю ладонь", "hand over mouth"),
        entry("😐", "нейтральный", "neutral face"), entry("😑", "без эмоций", "expressionless"), entry("🙄", "закатил глаза", "rolling eyes"), entry("😬", "гримаса", "grimacing"),
        entry("😴", "сон сплю", "sleeping"), entry("🤤", "слюни", "drooling"), entry("😪", "сонный", "sleepy"), entry("😷", "маска болезнь", "medical mask"),
        entry("🤒", "температура болезнь", "thermometer fever"), entry("🤕", "травма бинт", "head bandage"), entry("🤢", "тошнота", "nauseated"), entry("🤮", "рвота", "vomiting"),
        entry("🥴", "пьяный головокружение", "woozy dizzy"), entry("😵", "оглушён", "dizzy face"), entry("🤠", "ковбой", "cowboy"), entry("🥸", "маскировка усы", "disguise moustache"),
        entry("😈", "чёрт рожки", "devil horns"), entry("💀", "череп смерть", "skull"), entry("🤡", "клоун", "clown"), entry("👻", "призрак", "ghost"),
        entry("👽", "пришелец", "alien"), entry("🤖", "робот", "robot"), entry("💩", "какашка", "poop"), entry("😺", "кот улыбка", "smiling cat"),
        entry("👍", "палец вверх лайк", "thumbs up like"), entry("👎", "палец вниз дизлайк", "thumbs down dislike"), entry("👌", "ок окей", "OK hand"), entry("✌️", "победа мир", "peace victory"),
        entry("🤞", "скрещенные пальцы удача", "fingers crossed luck"), entry("🤟", "люблю тебя жест", "love you gesture"), entry("🤘", "рок коза", "rock on horns"), entry("🤙", "позвони шака", "call me"),
        entry("👈", "указывает влево", "point left"), entry("👉", "указывает вправо", "point right"), entry("👆", "указывает вверх", "point up"), entry("👇", "указывает вниз", "point down"),
        entry("☝️", "внимание палец", "index pointing up"), entry("✋", "ладонь стоп", "raised hand stop"), entry("🤚", "тыльная сторона", "raised back of hand"), entry("🖐️", "пять пальцев", "open hand fingers"),
        entry("🖖", "вулканский салют спок", "Vulcan salute Spock"), entry("👋", "привет пока машет", "wave hello goodbye"), entry("🤝", "рукопожатие сделка", "handshake"), entry("🙏", "спасибо мольба", "folded hands thanks pray"),
        entry("✊", "кулак", "raised fist"), entry("👊", "удар кулак бро", "fist bump"), entry("🤛", "кулак влево", "left fist"), entry("🤜", "кулак вправо", "right fist"),
        entry("👏", "аплодисменты хлопки", "clapping applause"), entry("🙌", "руки вверх ура", "raised hands hooray"), entry("👐", "открытые ладони", "open hands"), entry("🤲", "ладони вместе", "palms up together"),
        entry("💪", "бицепс сила", "biceps strong"), entry("🦾", "механическая рука", "mechanical arm"), entry("✍️", "пишет рука", "writing hand"), entry("🤳", "селфи", "selfie"),
        entry("💅", "маникюр ногти", "nail polish"), entry("👂", "ухо слушаю", "ear listen"), entry("👀", "глаза смотрю", "eyes look"), entry("👁️", "глаз", "eye"),
        entry("🧠", "мозг", "brain"), entry("🦷", "зуб", "tooth"), entry("👅", "язык", "tongue"), entry("👄", "губы", "lips"),
        entry("🗣️", "говорит голова", "speaking head"), entry("👤", "силуэт", "silhouette"), entry("🚶", "идёт пешеход", "walking"), entry("🏃", "бежит бегун", "running"),
        entry("🧍", "стоит", "standing"), entry("🤷", "пожимает плечами хз", "shrug"), entry("🤦", "фейспалм рука лицо", "facepalm"), entry("💁", "информация жест", "tipping hand")
      ]
    },
    {
      label: t("emoji.nature"), icon: icon("leaf"),
      items: [
        entry("🐶", "собака щенок", "dog"), entry("🐱", "кошка кот", "cat"), entry("🐭", "мышь", "mouse"), entry("🐹", "хомяк", "hamster"),
        entry("🐰", "кролик заяц", "rabbit bunny"), entry("🦊", "лиса", "fox"), entry("🐻", "медведь", "bear"), entry("🐼", "панда", "panda"),
        entry("🐨", "коала", "koala"), entry("🐯", "тигр", "tiger"), entry("🦁", "лев", "lion"), entry("🐮", "корова", "cow"),
        entry("🐷", "свинья", "pig"), entry("🐸", "лягушка", "frog"), entry("🐵", "обезьяна", "monkey"), entry("🐔", "курица", "chicken"),
        entry("🐧", "пингвин", "penguin"), entry("🐦", "птица", "bird"), entry("🦅", "орёл", "eagle"), entry("🦉", "сова", "owl"),
        entry("🐺", "волк", "wolf"), entry("🐗", "кабан", "boar"), entry("🐴", "лошадь конь", "horse"), entry("🦄", "единорог", "unicorn"),
        entry("🐝", "пчела", "bee"), entry("🦋", "бабочка", "butterfly"), entry("🐌", "улитка", "snail"), entry("🐞", "божья коровка", "ladybug"),
        entry("🐢", "черепаха", "turtle"), entry("🐍", "змея", "snake"), entry("🦖", "динозавр тирекс", "T. rex dinosaur"), entry("🐙", "осьминог", "octopus"),
        entry("🦀", "краб", "crab"), entry("🐠", "рыба", "tropical fish"), entry("🐬", "дельфин", "dolphin"), entry("🐳", "кит", "whale"),
        entry("🌵", "кактус", "cactus"), entry("🌲", "ель ёлка", "pine tree"), entry("🌴", "пальма", "palm tree"), entry("🍀", "клевер удача", "four leaf clover"),
        entry("🌿", "трава зелень", "herb leaves"), entry("🍁", "клён осень", "maple leaf"), entry("🌸", "сакура цветок", "cherry blossom"), entry("🌹", "роза", "rose"),
        entry("🌻", "подсолнух", "sunflower"), entry("🌙", "луна месяц", "crescent moon"), entry("⭐", "звезда", "star"), entry("🌈", "радуга", "rainbow"),
        entry("☀️", "солнце", "sun"), entry("⛅", "облака", "partly cloudy"), entry("🌧️", "дождь", "rain cloud"), entry("⛈️", "гроза", "thunderstorm"),
        entry("❄️", "снежинка снег", "snowflake"), entry("🔥", "огонь пламя", "fire flame"), entry("💧", "капля вода", "water droplet"), entry("🌊", "волна море", "wave ocean")
      ]
    },
    {
      label: t("emoji.food"), icon: icon("cup"),
      items: [
        entry("🍎", "яблоко", "apple"), entry("🍌", "банан", "banana"), entry("🍉", "арбуз", "watermelon"), entry("🍇", "виноград", "grapes"),
        entry("🍓", "клубника", "strawberry"), entry("🍒", "вишня", "cherries"), entry("🍑", "персик", "peach"), entry("🍍", "ананас", "pineapple"),
        entry("🥝", "киви", "kiwi"), entry("🍅", "помидор", "tomato"), entry("🥑", "авокадо", "avocado"), entry("🥕", "морковь", "carrot"),
        entry("🌽", "кукуруза", "corn"), entry("🥔", "картошка", "potato"), entry("🍞", "хлеб", "bread"), entry("🥐", "круассан", "croissant"),
        entry("🥞", "блины", "pancakes"), entry("🧀", "сыр", "cheese"), entry("🍖", "мясо", "meat on bone"), entry("🍗", "курица ножка", "chicken leg"),
        entry("🥓", "бекон", "bacon"), entry("🍔", "бургер", "hamburger"), entry("🍟", "картошка фри", "fries"), entry("🍕", "пицца", "pizza"),
        entry("🌭", "хот-дог", "hot dog"), entry("🌮", "тако", "taco"), entry("🥪", "сэндвич", "sandwich"), entry("🍜", "лапша рамен", "ramen noodles"),
        entry("🍝", "паста спагетти", "spaghetti"), entry("🍣", "суши", "sushi"), entry("🍤", "креветка", "fried shrimp"), entry("🥟", "пельмени", "dumpling"),
        entry("🍚", "рис", "rice"), entry("🍳", "яичница", "fried egg"), entry("🥗", "салат", "salad"), entry("🍿", "попкорн", "popcorn"),
        entry("🍦", "мороженое", "ice cream"), entry("🍩", "пончик", "doughnut"), entry("🍪", "печенье", "cookie"), entry("🎂", "торт день рождения", "birthday cake"),
        entry("🍰", "кусок торта", "cake slice"), entry("🍫", "шоколад", "chocolate"), entry("🍬", "конфета", "candy"), entry("☕", "кофе чай", "coffee"),
        entry("🍵", "зелёный чай", "tea"), entry("🥤", "стакан напиток", "cup with straw"), entry("🍺", "пиво", "beer"), entry("🍷", "вино", "wine"),
        entry("🥂", "бокалы тост", "clinking glasses"), entry("🍾", "шампанское", "champagne"), entry("🧊", "лёд", "ice cube"), entry("🍋", "лимон", "lemon")
      ]
    },
    {
      label: t("emoji.activities"), icon: icon("trophy"),
      items: [
        entry("⚽", "футбол мяч", "football soccer"), entry("🏀", "баскетбол", "basketball"), entry("🏈", "американский футбол", "American football"), entry("⚾", "бейсбол", "baseball"),
        entry("🎾", "теннис", "tennis"), entry("🏐", "волейбол", "volleyball"), entry("🏓", "пинг-понг настольный", "table tennis ping pong"), entry("🏸", "бадминтон", "badminton"),
        entry("🥊", "бокс перчатка", "boxing"), entry("🥋", "карате кимоно", "martial arts"), entry("⛸️", "коньки", "ice skating"), entry("🎿", "лыжи", "skiing"),
        entry("🛹", "скейт", "skateboard"), entry("🚴", "велосипед", "cycling"), entry("🏋️", "штанга зал качалка", "lifting weights"), entry("🤸", "акробатика", "cartwheel"),
        entry("🏊", "плавание", "swimming"), entry("🧗", "скалолазание", "climbing"), entry("🏆", "кубок победа", "trophy"), entry("🥇", "золото первое", "gold medal"),
        entry("🥈", "серебро второе", "silver medal"), entry("🥉", "бронза третье", "bronze medal"), entry("🏅", "медаль", "sports medal"), entry("🎖️", "военная медаль", "military medal"),
        entry("🎮", "геймпад игры", "game controller"), entry("🕹️", "джойстик аркада", "joystick"), entry("🎲", "кубик кости", "dice"), entry("♟️", "шахматы пешка", "chess"),
        entry("🧩", "пазл", "puzzle"), entry("🎯", "дартс цель", "bullseye darts"), entry("🎳", "боулинг", "bowling"), entry("🎰", "слот казино", "slot machine"),
        entry("🎻", "скрипка", "violin"), entry("🎸", "гитара", "guitar"), entry("🎹", "пианино клавиши", "piano keyboard"), entry("🥁", "барабаны", "drum"),
        entry("🎤", "микрофон вокал", "microphone"), entry("🎧", "наушники", "headphones"), entry("🎷", "саксофон", "saxophone"), entry("🎺", "труба", "trumpet"),
        entry("🎨", "палитра рисование", "art palette"), entry("🎬", "хлопушка кино", "clapperboard film"), entry("🎭", "театр маски", "theatre masks"), entry("🎪", "цирк шатёр", "circus"),
        entry("🎟️", "билет", "tickets"), entry("🎉", "праздник хлопушка конфетти", "party popper"), entry("🎊", "конфетти шар", "confetti"), entry("🎈", "шарик", "balloon")
      ]
    },
    {
      label: t("emoji.travel"), icon: icon("compass"),
      items: [
        entry("🚗", "машина авто", "car"), entry("🚕", "такси", "taxi"), entry("🚌", "автобус", "bus"), entry("🚎", "троллейбус", "trolleybus"),
        entry("🏎️", "гоночная формула", "race car"), entry("🚓", "полиция машина", "police car"), entry("🚑", "скорая", "ambulance"), entry("🚒", "пожарная", "fire engine"),
        entry("🚚", "грузовик", "truck"), entry("🚜", "трактор", "tractor"), entry("🛵", "скутер мопед", "motor scooter"), entry("🏍️", "мотоцикл", "motorcycle"),
        entry("🚲", "велосипед", "bicycle"), entry("🛴", "самокат", "kick scooter"), entry("🚂", "паровоз поезд", "steam train"), entry("🚆", "поезд", "train"),
        entry("🚇", "метро", "metro subway"), entry("🚊", "трамвай", "tram"), entry("✈️", "самолёт", "airplane"), entry("🛫", "взлёт", "takeoff"),
        entry("🚀", "ракета космос", "rocket"), entry("🛸", "нло тарелка", "flying saucer UFO"), entry("🚁", "вертолёт", "helicopter"), entry("⛵", "парусник яхта", "sailboat"),
        entry("🚢", "корабль", "ship"), entry("⚓", "якорь", "anchor"), entry("🗺️", "карта", "map"), entry("🧭", "компас", "compass"),
        entry("🏔️", "гора снег", "snowy mountain"), entry("🌋", "вулкан", "volcano"), entry("🏕️", "кемпинг палатка", "camping"), entry("🏖️", "пляж", "beach"),
        entry("🏝️", "остров", "island"), entry("🏙️", "город", "city skyline"), entry("🌃", "ночной город", "night city"), entry("🌅", "рассвет", "sunrise"),
        entry("🌇", "закат", "sunset"), entry("🗽", "статуя свободы", "Statue of Liberty"), entry("🗼", "башня", "Tokyo Tower"), entry("🏰", "замок", "castle"),
        entry("⛪", "церковь", "church"), entry("🕌", "мечеть", "mosque"), entry("🏠", "дом", "house"), entry("🏢", "офис здание", "office building")
      ]
    },
    {
      label: t("emoji.objects"), icon: icon("bulb"),
      items: [
        entry("⌚", "часы", "watch"), entry("📱", "телефон смартфон", "phone"), entry("💻", "ноутбук", "laptop"), entry("⌨️", "клавиатура", "keyboard"),
        entry("🖥️", "монитор компьютер", "monitor desktop computer"), entry("🖨️", "принтер", "printer"), entry("🖱️", "мышь компьютерная", "computer mouse"), entry("💾", "дискета сохранить", "floppy disk"),
        entry("💿", "диск cd", "CD disc"), ["📀", "dvd"], entry("📷", "фотоаппарат камера", "camera"), entry("🎥", "видеокамера", "movie camera"),
        entry("📺", "телевизор", "television"), entry("📻", "радио", "radio"), entry("🎙️", "студийный микрофон", "studio microphone"), entry("⏰", "будильник", "alarm clock"),
        entry("🕰️", "каминные часы", "mantel clock"), entry("⌛", "песочные часы", "hourglass"), entry("🔋", "батарейка", "battery"), entry("🔌", "вилка розетка", "power plug"),
        entry("💡", "лампочка идея", "light bulb"), entry("🔦", "фонарик", "flashlight"), entry("🕯️", "свеча", "candle"), entry("🛢️", "бочка", "oil drum"),
        entry("💵", "доллары деньги", "dollar banknote"), entry("💰", "мешок денег", "money bag"), entry("💳", "карта банковская", "credit card"), entry("💎", "бриллиант алмаз", "diamond"),
        entry("⚖️", "весы справедливость", "scales"), entry("🔧", "гаечный ключ", "wrench"), entry("🔨", "молоток", "hammer"), entry("⚙️", "шестерня настройки", "gear"),
        entry("🔩", "болт гайка", "nut and bolt"), entry("🧲", "магнит", "magnet"), entry("🔫", "пистолет", "water pistol"), entry("💣", "бомба", "bomb"),
        entry("🔪", "нож", "knife"), entry("🗡️", "кинжал меч", "dagger"), entry("🛡️", "щит", "shield"), entry("🚬", "сигарета", "cigarette"),
        entry("🔑", "ключ", "key"), entry("🗝️", "старый ключ", "old key"), entry("🚪", "дверь", "door"), entry("🛏️", "кровать", "bed"),
        entry("🛋️", "диван", "couch"), entry("🚽", "туалет", "toilet"), entry("🚿", "душ", "shower"), entry("🛁", "ванна", "bathtub"),
        entry("📦", "коробка посылка", "package box"), entry("📫", "почтовый ящик", "mailbox"), entry("📜", "свиток", "scroll"), entry("📌", "кнопка пин", "pushpin"),
        entry("📎", "скрепка", "paperclip"), entry("✂️", "ножницы", "scissors"), entry("🖊️", "ручка", "pen"), entry("📝", "заметка карандаш", "memo note")
      ]
    },
    {
      label: t("emoji.symbols"), icon: icon("heart"),
      items: [
        entry("❤️", "сердце красное любовь", "red heart"), entry("🧡", "оранжевое сердце", "orange heart"), entry("💛", "жёлтое сердце", "yellow heart"), entry("💚", "зелёное сердце", "green heart"),
        entry("💙", "синее сердце", "blue heart"), entry("💜", "фиолетовое сердце", "purple heart"), entry("🖤", "чёрное сердце", "black heart"), entry("🤍", "белое сердце", "white heart"),
        entry("💔", "разбитое сердце", "broken heart"), entry("❣️", "сердце восклицание", "heart exclamation"), entry("💕", "два сердца", "two hearts"), entry("💞", "сердца кружатся", "revolving hearts"),
        entry("💯", "сто процентов", "hundred points"), entry("💢", "злость символ", "anger symbol"), entry("💥", "взрыв бум", "collision explosion"), entry("💫", "головокружение звёзды", "dizzy star"),
        entry("💦", "капли пот", "sweat droplets"), entry("💨", "дым ветер", "dash wind"), entry("🕳️", "дыра", "hole"), entry("💬", "сообщение пузырь", "speech balloon"),
        entry("🗨️", "реплика", "left speech bubble"), entry("💭", "мысль облако", "thought bubble"), entry("♨️", "горячие источники", "hot springs"), entry("✅", "галочка да", "check mark"),
        entry("❌", "крестик нет", "cross mark"), entry("❓", "вопрос", "question mark"), entry("❗", "восклицание", "exclamation mark"), entry("⚠️", "предупреждение", "warning"),
        entry("🚫", "запрещено", "prohibited"), entry("♻️", "переработка", "recycle"), entry("⚜️", "лилия", "fleur-de-lis"), entry("🔱", "трезубец", "trident"),
        entry("📛", "бейдж имя", "name badge"), entry("🔰", "новичок", "beginner symbol"), entry("⭕", "круг", "red circle"), entry("🛑", "стоп знак", "stop sign"),
        entry("💤", "сон zzz", "sleep zzz"), entry("♠️", "пики", "spades"), entry("♥️", "червы", "hearts suit"), entry("♦️", "бубны", "diamonds suit"),
        entry("♣️", "трефы", "clubs"), entry("🃏", "джокер", "joker"), entry("🀄", "маджонг", "mahjong"), entry("🕐", "час времени", "one o’clock"),
        entry("➕", "плюс", "plus"), entry("➖", "минус", "minus"), entry("➗", "деление", "divide"), entry("✖️", "умножение", "multiply"),
        entry("♾️", "бесконечность", "infinity"), entry("🔞", "18 плюс", "18+ adults only"), entry("☢️", "радиация", "radioactive"), entry("☣️", "биоопасность", "biohazard")
      ]
    },
    {
      label: t("emoji.flags"), icon: icon("flag"), items: [
        ...countryFlags(locale), entry("🏳️", "белый флаг", "white flag"), entry("🏴", "чёрный флаг", "black flag"), entry("🏳️‍🌈", "радужный флаг", "rainbow flag"),
      ],
    },
  ];
}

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

function frequentEmoji(categories: EmojiCategory[]): EmojiEntry[] {
  const entries = new Map(categories.flatMap((category) => category.items).map((item) => [item[0], item]));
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
      <header class="ep-preview-head"><h2 id="ep-preview-title" tabindex="-1">${t("emoji.preview")}</h2></header>
      <div class="ep-preview-content">
        <figure class="ep-preview-canvas crop-frame"><img class="ep-preview-image" draggable="false" alt="${t("emoji.selectedImage")}"></figure>
        <div class="ep-preview-details">
          ${cropControls()}<div class="ep-preview-samples">
            <figure><div><span class="ep-preview-reaction"><span class="crop-frame crop-mini"><img alt=""></span>1</span></div><figcaption>${t("emoji.asReaction")}</figcaption></figure>
            <figure><div><span class="crop-frame crop-mini"><img alt=""></span></div><figcaption>${t("emoji.inMessage")}</figcaption></figure>
          </div>
          <label for="ep-preview-channel">${t("emoji.server")}</label>
          <select id="ep-preview-channel" name="workspace">${destinations.map((item) =>
            `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("")}</select>
        </div>
      </div>
      <p class="ep-preview-status" role="status"></p>
      <footer><button type="button" class="ghost">${t("common.cancel")}</button><button type="submit" class="primary">${t("emoji.done")}</button></footer>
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
    status.textContent = t("emoji.uploading");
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
  const standard = standardCategories(getLocale());
  const customHtml = opts.allowCustom
    ? `<form class="ep-custom" autocomplete="off">
         <input class="ep-custom-input" type="text" maxlength="${CUSTOM_REACTION_MAX * 2}" placeholder="${t("emoji.customLimit", {max: CUSTOM_REACTION_MAX})}" aria-label="${t("emoji.custom")}" />
         <button class="ep-custom-btn" type="submit" disabled>${t("emoji.add")}</button>
         <div class="ep-custom-error" aria-live="polite"></div>
       </form>`
    : "";
  root.innerHTML = `
    <div class="ep-card" role="dialog" aria-label="${t("emoji.picker")}">
      <div class="ep-toolbar">
        <label class="ep-search-field">${icon("search", {size: 15})}<input class="ep-search" type="search" placeholder="${t("emoji.searchHint")}" aria-label="${t("emoji.search")}" /></label>
        ${library?.create ? `<button ${library.destinations?.length ? "" : "hidden"} class="ep-upload-toggle" type="button">${icon("plus", {size: 15})}${t("emoji.upload")}</button>` : ""}
      </div>
      <p class="ep-library-status" role="status" hidden></p>
      <div class="ep-layout">
        <nav class="ep-categories" aria-label="${t("emoji.categories")}"></nav>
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
    const categories = [...customGroups, ...standard];
    if (!q) {
      const sections = [{ label: t("emoji.frequent"), items: frequentEmoji(categories) }, ...categories];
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
          : `<div class="ep-empty">${t("emoji.noResults")}</div>`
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
    const sections = [{label: t("emoji.frequent"), icon: icon("clock")}, ...customGroups, ...standard];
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
    status.textContent = t("emoji.libraryFailed");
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
          ? t("emoji.tooLong", {max: CUSTOM_REACTION_MAX, length: checked.length})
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
