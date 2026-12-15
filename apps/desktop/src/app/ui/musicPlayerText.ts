import { getLocale } from "../i18n";

const labels = {
  reveal: ["Показать название целиком", "Show full title"],
  collapse: ["Свернуть название", "Collapse title"],
  artist: ["Исполнитель", "Artist"],
  uploader: ["Кто добавил", "Added by"],
  added: ["Когда добавили", "Date added"],
  unknown: ["Неизвестно", "Unknown"],
  source: ["Источник", "Source"],
  autoSave: ["Сохранится на сервере при воспроизведении", "Saved to the server on playback"],
  filters: ["Фильтры медиатеки", "Library filters"],
  library: ["Медиатека", "Library"],
  searchLibrary: ["Поиск в медиатеке", "Search library"],
  reset: ["Сбросить", "Reset"],
  show: ["Показать", "Show"],
  all: ["Все", "All"],
  anyTime: ["За всё время", "All time"],
  today: ["Сегодня", "Today"],
  lastWeek: ["За 7 дней", "Last 7 days"],
  lastMonth: ["За 30 дней", "Last 30 days"],
  sort: ["Порядок", "Sort order"],
  default: ["По умолчанию", "Default"],
  newest: ["Сначала новые", "Newest first"],
  oldest: ["Сначала старые", "Oldest first"],
  shortest: ["Сначала короткие", "Shortest first"],
  longest: ["Сначала длинные", "Longest first"],
  page: ["Страница медиатеки", "Library page"],
  previous: ["Предыдущая страница", "Previous page"],
  next: ["Следующая страница", "Next page"],
  of: ["из", "of"],
  downloading: ["Сохраняется на сервере", "Saving to server"],
  downloadFailed: ["Не удалось сохранить на сервере", "Couldn't save to server"],
  delete: ["Удалить с сервера", "Delete from server"],
  confirmDelete: ["Удалить запись с сервера для всех?", "Delete this track from the server for everyone?"],
  inUse: ["Запись воспроизводится или стоит в очереди. Уберите её из очереди или дождитесь окончания.", "The track is playing or queued. Remove it from the queue or wait for playback to finish."],
  denied: ["Нет прав на удаление этой записи.", "You don’t have permission to delete this track."],
  missing: ["Записи уже нет в медиатеке.", "The track is no longer in the library."],
  failed: ["Не удалось удалить запись с сервера. Попробуйте ещё раз.", "Couldn't delete the track from the server. Try again."],
} as const;

export type LibraryError = "inUse" | "denied" | "missing" | "failed";

export function musicText(label: keyof typeof labels): string {
  return labels[label][getLocale() === "en" ? 1 : 0];
}
