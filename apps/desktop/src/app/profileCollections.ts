import { getLocale, t } from "./i18n";

// The public profile is independent of the local application theme. Each set
// chooses three separately editable items alongside the banner and name colors.
export const profileCollections = [
  {
    id: "horizon", palette: ["#47385c", "#c65c44", "#ffcd76", "#ffa4a6"],
    frame: ["Солнечное кольцо", "Solar ring"], effect: ["Медленный закат", "Slow sunset"], card: ["Тёплое стекло", "Warm glass"],
  },
  {
    id: "singularity", palette: ["#0f1232", "#573681", "#c5b4ff", "#81d6fc"],
    frame: ["Аккреционный диск", "Accretion disk"], effect: ["Звёздная пыль", "Stardust"], card: ["Космический градиент", "Cosmic gradient"],
  },
  {
    id: "depth", palette: ["#157a8e", "#101f52", "#67e6ec", "#b3cffd"],
    frame: ["Водяное кольцо", "Water ring"], effect: ["Пузырьки", "Bubbles"], card: ["Океаническое стекло", "Ocean glass"],
  },
  {
    id: "sakura", palette: ["#a54878", "#f7b3b0", "#ffacca", "#ffded0"],
    frame: ["Цветущая ветка", "Blossom branch"], effect: ["Лепестки", "Petals"], card: ["Светлая бумага", "Pale paper"],
  },
  {
    id: "storm", palette: ["#272c4d", "#555997", "#9acaff", "#d4c4ff"],
    frame: ["Электрические дуги", "Electric arcs"], effect: ["Далёкие вспышки", "Distant lightning"], card: ["Световой контур", "Luminous edge"],
  },
  {
    id: "cyberpunk", palette: ["#322161", "#175d7f", "#ff87e0", "#66f1fb"],
    frame: ["Сегментированный неон", "Neon segments"], effect: ["Цифровые помехи", "Digital glitches"], card: ["Голографическая панель", "Holo panel"],
  },
  {
    id: "obsidian", palette: ["#14151e", "#444653", "#e7e9f4", "#babfd9"],
    frame: ["Чёрный металл", "Black metal"], effect: ["Слабые блики", "Soft glints"], card: ["Матовая поверхность", "Matte finish"],
  },
  {
    id: "emerald", palette: ["#0a403b", "#18814e", "#7bf0c1", "#d9ee90"],
    frame: ["Кристаллическая оправа", "Crystal rim"], effect: ["Преломление света", "Refraction"], card: ["Изумрудное стекло", "Emerald glass"],
  },
  {
    id: "cassette", palette: ["#6a325c", "#ab6359", "#ffbf7f", "#90f0e2"],
    frame: ["Ретро-пластик", "Retro plastic"], effect: ["Аналоговый шум", "Analog noise"], card: ["Пиксельный интерфейс", "Pixel panel"],
  },
  {
    id: "moonlight", palette: ["#151f43", "#535882", "#c2cdff", "#f4e3bf"],
    frame: ["Фазы Луны", "Moon phases"], effect: ["Медленные облака", "Drifting clouds"], card: ["Серебристый градиент", "Silver gradient"],
  },
] as const;

export type ProfileCollectionId = typeof profileCollections[number]["id"];
const collections = new Map<string, typeof profileCollections[number]>(profileCollections.map(set => [set.id, set]));
const baseFrames = ["gold", "neon", "rainbow", "frost", "ember"];
const baseEffects = ["sparkles", "pulse", "rain", "aurora"];
const baseCards = ["outline", "glass", "ribbon", "paper"] as const;

export type CardId = ProfileCollectionId | typeof baseCards[number];

export function isProfileCard(value: unknown): value is CardId {
  return typeof value === "string" && (collections.has(value) || baseCards.some(id => id === value));
}

// Do not allocate option arrays or localize labels for every avatar in the chat.
export const isAvatarFrame = (id: string) => collections.has(id) || baseFrames.includes(id);
export const isProfileEffect = (id: string) => collections.has(id) || baseEffects.includes(id);

const components = {
  frame: { ids: baseFrames, prefix: "deco" },
  effect: { ids: baseEffects, prefix: "fx" },
  card: { ids: baseCards, prefix: "ps.message_card" },
} as const;

export function profileOptions(kind: keyof typeof components) {
  const language = getLocale() === "ru" ? 0 : 1;
  const { ids, prefix } = components[kind];
  return [
    ...ids.map(id => ({ id, label: t(`${prefix}.${id}`) })),
    ...profileCollections.map(row => ({ id: row.id, label: row[kind][language] })),
  ];
}

export function collectionById(id: string) { return collections.get(id); }
