// All text of the interface. `tr` must have the same keys as `en`.

const en = {
  "language": "Language",
  "tab.leftovers": "Leftovers",
  "tab.history": "History",
  "scan": "Scan again",
  "scan.running": "Scanning…",
  "loading": "Loading…",
  "source.flatpak": "Flatpak",
  "source.pacman": "pacman",
  "list.empty": "No leftovers found.",
  "list.failed": "The scan could not be completed.",
  "list.incomplete": "The scan is incomplete, so there may be leftovers that are not shown.",
  "list.leftovers": "Leftovers ({count})",
  "list.others": "Other folders, for information ({count})",
  "list.noMatch": "Nothing matches the search.",
  "search": "Search",
  "search.hint": "Name, location or package",
  "filter.status": "Status",
  "filter.place": "Location",
  "filter.all": "All",
  "status.leftover": "Leftover",
  "status.installed": "Installed package",
  "status.app": "Installed Flatpak app",
  "status.program": "Program",
  "status.removed": "Removed package",
  "status.not-installed": "App not installed",
  "status.plasma": "Created by KDE",
  "status.unknown": "Unknown origin",
  "origin.app": "This is the folder of the installed app “{package}”.",
  "origin.installed": "It has the same name as the installed package “{package}”.",
  "origin.installed.similar": "Its name is similar to the installed package “{package}”.",
  "origin.program": "There is a program with this or a similar name.",
  "origin.removed": "It has the same name as “{package}”, which pacman removed.",
  "origin.removed.similar": "Its name is similar to “{package}”, which pacman removed.",
  "origin.not-installed": "The app “{package}” is not installed.",
  "origin.plasma": "KDE's browser integration created it, not the app.",
  "origin.unknown": "Nothing shows which program created it.",
  "relations": "Connections",
  "relations.none": "No other folder has this name.",
  "relations.removed": "Removed on {date}",
  "relations.unknown": "Unknown program",
  "relations.kde": "KDE browser integration",
  "relations.sure": "Same name or app ID",
  "relations.unsure": "Similar name or unknown origin",
  "info.name": "A matching name is a hint. It does not prove that the program created the folder.",
  "info.only": "For information only. An unknown origin does not mean that you can delete it.",
  "detail.empty": "Choose an item to see where it may come from.",
  "detail.path": "Location",
  "detail.size": "Size",
  "detail.size.incomplete": "at least {size}",
  "detail.contents": "Contents",
  "detail.contents.none": "no files",
  "detail.source": "Source",
  "detail.confidence": "Confidence",
  "detail.reason": "Reason",
  "detail.origin": "Origin",
  "detail.notLeftover": "Not a leftover",
  "kind.cache": "cache",
  "kind.config": "settings (may include profiles)",
  "kind.userData": "user data",
  "confidence.high": "High",
  "confidence.guess": "Guess",
  "confidence.note": "This is about where the files come from, not about whether you need them.",
  "evidence.flatpak-launched": "The app was launched before, but is not installed now.",
  "evidence.pacman-same-name": "pacman removed the package “{package}”, which has the same name.",
  "evidence.pacman-similar-name": "pacman removed the package “{package}”, which has a similar name.",
  "warning.userData": "It may contain saves, profiles or keys.",
  "warning.incomplete": "Some of the contents could not be read.",
  "trash": "Move to trash…",
  "trash.running": "Checking again and moving…",
  "trash.done": "“{name}” was moved to the trash. You can restore it from History.",
  "confirm.title": "Move this to the trash?",
  "confirm.note": "You can move it back until the trash is emptied.",
  "confirm.no": "Cancel",
  "confirm.yes": "Move to trash",
  "history.empty": "Nothing was moved yet.",
  "history.time": "Time",
  "history.action": "Action",
  "history.path": "Location",
  "history.state": "Result",
  "history.trash": "Moved to trash",
  "history.restore": "Restored (no. {id})",
  "history.trash.failed": "Move to trash",
  "history.restore.failed": "Restore (no. {id})",
  "state.done": "Done",
  "state.restored": "Done, restored later",
  "state.pending": "Not finished",
  "state.failed": "Failed: {reason}",
  "restore": "Restore",
  "restore.running": "Restoring…",
  "restore.done": "Restored: {path}",
  "skip.installed": "Installed",
  "skip.created-by-plasma": "Created by KDE's browser integration, not by the app",
  "skip.no-evidence": "Unclear, no evidence of a removed app",
  "skip.variant-installed": "Another variant or a replacement is installed",
  "skip.program-exists": "A program with this name exists outside pacman",
  "skip.modified-after-removal": "Changed after the package was removed",
  "skip.unreadable": "Could not be read",
  "problem": "The {source} scan is incomplete: {reason}",
  "problem.command-not-found": "the command “{subject}” was not found.",
  "problem.command-failed": "“{subject}” reported a problem.",
  "problem.unexpected-output": "“{subject}” printed something unexpected.",
  "problem.unreadable": "{subject} could not be read.",
  "problem.not-a-directory": "{subject} is not a real directory. Symbolic links are not followed.",
  "problem.flatpak-needed": "the Flatpak list is needed to rule out apps that are still installed.",
  "error.unknown": "Something unexpected happened.",
  "error.stale-scan": "The list is out of date. Scan again.",
  "error.home": "The home directory could not be opened.",
  "error.trash-location": "A trash outside ~/.local/share is not supported.",
  "error.not-listed": "It is not listed as a leftover any more.",
  "error.incomplete": "It cannot be moved, because some of its contents could not be checked.",
  "error.not-allowed": "This location is never moved.",
  "error.protected": "This directory is protected.",
  "error.busy": "Another Bayterek process is working. Try again later.",
  "error.journal": "Nothing was moved, because the history cannot be used.",
  "error.not-recorded": "The files were moved, but the result could not be recorded. Check History.",
  "error.trash-unusable": "The trash cannot be used.",
  "error.other-filesystem": "The trash is on another filesystem.",
  "error.changed": "Nothing was moved, because the directory changed since the scan.",
  "error.moved-wrong-directory": "The directory was replaced during the move. The replacement is in the trash.",
  "error.nothing-to-restore": "There is nothing to restore for this entry.",
  "error.already-restored": "It was already restored.",
  "error.not-in-trash": "It is no longer in the trash.",
  "error.path-taken": "Something else exists at the original location. Nothing was overwritten.",
  "error.interrupted": "It was interrupted before the move.",
  "error.io": "The files could not be moved.",
} as const;

export type Key = keyof typeof en;

const tr: Record<Key, string> = {
  "language": "Dil",
  "tab.leftovers": "Kalıntılar",
  "tab.history": "Geçmiş",
  "scan": "Yeniden tara",
  "scan.running": "Taranıyor…",
  "loading": "Yükleniyor…",
  "source.flatpak": "Flatpak",
  "source.pacman": "pacman",
  "list.empty": "Kalıntı bulunmadı.",
  "list.failed": "Tarama tamamlanamadı.",
  "list.incomplete": "Tarama eksik kaldı, burada görünmeyen kalıntılar olabilir.",
  "list.leftovers": "Kalıntılar ({count})",
  "list.others": "Diğer klasörler, bilgi amaçlı ({count})",
  "list.noMatch": "Aramaya uyan bir şey yok.",
  "search": "Ara",
  "search.hint": "Ad, konum veya paket",
  "filter.status": "Durum",
  "filter.place": "Konum",
  "filter.all": "Tümü",
  "status.leftover": "Kalıntı",
  "status.installed": "Kurulu paket",
  "status.app": "Kurulu Flatpak uygulaması",
  "status.program": "Program",
  "status.removed": "Kaldırılmış paket",
  "status.not-installed": "Kurulu olmayan uygulama",
  "status.plasma": "KDE oluşturmuş",
  "status.unknown": "Kaynağı bilinmiyor",
  "origin.app": "Kurulu “{package}” uygulamasının klasörü.",
  "origin.installed": "Kurulu “{package}” paketiyle aynı adı taşıyor.",
  "origin.installed.similar": "Adı, kurulu “{package}” paketine benziyor.",
  "origin.program": "Bu adda veya benzer adda bir program var.",
  "origin.removed": "pacman'in kaldırdığı “{package}” paketiyle aynı adı taşıyor.",
  "origin.removed.similar": "Adı, pacman'in kaldırdığı “{package}” paketine benziyor.",
  "origin.not-installed": "“{package}” uygulaması kurulu değil.",
  "origin.plasma": "Uygulama değil, KDE'nin tarayıcı bütünleşmesi oluşturmuş.",
  "origin.unknown": "Hangi programın oluşturduğuna dair bir iz yok.",
  "relations": "Bağlantılar",
  "relations.none": "Bu adda başka klasör yok.",
  "relations.removed": "Kaldırılma: {date}",
  "relations.unknown": "Bilinmeyen program",
  "relations.kde": "KDE tarayıcı bütünleşmesi",
  "relations.sure": "Aynı ad veya uygulama kimliği",
  "relations.unsure": "Benzer ad veya bilinmeyen kaynak",
  "info.name": "Ad eşleşmesi bir ipucudur. Klasörü o programın oluşturduğunu kanıtlamaz.",
  "info.only": "Yalnızca bilgi amaçlı. Kaynağının bilinmemesi silinebileceği anlamına gelmez.",
  "detail.empty": "Nereden gelmiş olabileceğini görmek için bir öğe seç.",
  "detail.path": "Konum",
  "detail.size": "Boyut",
  "detail.size.incomplete": "en az {size}",
  "detail.contents": "İçerik",
  "detail.contents.none": "dosya yok",
  "detail.source": "Paket kaynağı",
  "detail.confidence": "Güven",
  "detail.reason": "Gerekçe",
  "detail.origin": "Kaynak",
  "detail.notLeftover": "Kalıntı değil",
  "kind.cache": "önbellek",
  "kind.config": "ayar (profil içerebilir)",
  "kind.userData": "kullanıcı verisi",
  "confidence.high": "Yüksek",
  "confidence.guess": "Tahmin",
  "confidence.note": "Güven, dosyaların nereden geldiğiyle ilgilidir. Onlara ihtiyacın olup olmadığını söylemez.",
  "evidence.flatpak-launched": "Uygulama daha önce çalıştırılmış, ama şu an kurulu değil.",
  "evidence.pacman-same-name": "pacman, aynı adlı “{package}” paketini kaldırmış.",
  "evidence.pacman-similar-name": "pacman, benzer adlı “{package}” paketini kaldırmış.",
  "warning.userData": "Oyun kaydı, profil veya anahtar içerebilir.",
  "warning.incomplete": "İçeriğin bir kısmı okunamadı.",
  "trash": "Çöpe gönder…",
  "trash.running": "Yeniden kontrol edilip taşınıyor…",
  "trash.done": "“{name}” çöpe gönderildi. Geçmiş bölümünden geri alabilirsin.",
  "confirm.title": "Bu klasör çöpe gönderilsin mi?",
  "confirm.note": "Çöp boşaltılana kadar geri alabilirsin.",
  "confirm.no": "Vazgeç",
  "confirm.yes": "Çöpe gönder",
  "history.empty": "Henüz hiçbir şey taşınmadı.",
  "history.time": "Zaman",
  "history.action": "İşlem",
  "history.path": "Konum",
  "history.state": "Sonuç",
  "history.trash": "Çöpe gönderildi",
  "history.restore": "Geri alındı (no. {id})",
  "history.trash.failed": "Çöpe gönderme",
  "history.restore.failed": "Geri alma (no. {id})",
  "state.done": "Tamamlandı",
  "state.restored": "Tamamlandı, sonra geri alındı",
  "state.pending": "Bitmedi",
  "state.failed": "Başarısız: {reason}",
  "restore": "Geri al",
  "restore.running": "Geri alınıyor…",
  "restore.done": "Geri alındı: {path}",
  "skip.installed": "Kurulu",
  "skip.created-by-plasma": "Uygulama değil, KDE'nin tarayıcı bütünleşmesi oluşturmuş",
  "skip.no-evidence": "Belirsiz, kaldırılmış bir uygulamaya ait olduğuna dair kanıt yok",
  "skip.variant-installed": "Başka bir sürümü veya yerine geçen bir paket kurulu",
  "skip.program-exists": "pacman dışında bu adla bir program var",
  "skip.modified-after-removal": "Paket kaldırıldıktan sonra değişmiş",
  "skip.unreadable": "Okunamadı",
  "problem": "{source} taraması eksik: {reason}",
  "problem.command-not-found": "“{subject}” komutu bulunamadı.",
  "problem.command-failed": "“{subject}” bir sorun bildirdi.",
  "problem.unexpected-output": "“{subject}” beklenmeyen bir çıktı verdi.",
  "problem.unreadable": "{subject} okunamadı.",
  "problem.not-a-directory": "{subject} gerçek bir klasör değil. Sembolik bağlar izlenmez.",
  "problem.flatpak-needed": "hâlâ kurulu uygulamaları elemek için Flatpak listesi gerekiyor.",
  "error.unknown": "Beklenmeyen bir sorun oluştu.",
  "error.stale-scan": "Liste güncel değil. Yeniden tara.",
  "error.home": "Ev dizini açılamadı.",
  "error.trash-location": "~/.local/share dışındaki bir çöp desteklenmiyor.",
  "error.not-listed": "Artık kalıntı olarak listelenmiyor.",
  "error.incomplete": "İçeriğinin bir kısmı kontrol edilemediği için taşınamaz.",
  "error.not-allowed": "Bu konumdaki öğeler hiçbir zaman taşınmaz.",
  "error.protected": "Bu klasör korumalı.",
  "error.busy": "Başka bir Bayterek işlemi sürüyor. Biraz sonra yeniden dene.",
  "error.journal": "Geçmiş kullanılamadığı için hiçbir şey taşınmadı.",
  "error.not-recorded": "Dosyalar taşındı, ama sonuç kaydedilemedi. Geçmişi kontrol et.",
  "error.trash-unusable": "Çöp kullanılamıyor.",
  "error.other-filesystem": "Çöp başka bir dosya sisteminde.",
  "error.changed": "Klasör taramadan sonra değiştiği için hiçbir şey taşınmadı.",
  "error.moved-wrong-directory": "Klasör taşınırken değiştirildi. Yerine konan klasör çöpte.",
  "error.nothing-to-restore": "Bu kayıt için geri alınacak bir şey yok.",
  "error.already-restored": "Zaten geri alınmış.",
  "error.not-in-trash": "Artık çöpte değil.",
  "error.path-taken": "Eski konumda başka bir şey var. Hiçbir şeyin üzerine yazılmadı.",
  "error.interrupted": "Taşımadan önce yarıda kesildi.",
  "error.io": "Dosyalar taşınamadı.",
};

const texts = { en, tr };
export type Language = keyof typeof texts;

const STORAGE_KEY = "language";
const isLanguage = (value: string | null): value is Language => value === "en" || value === "tr";

const stored = localStorage.getItem(STORAGE_KEY);
let current: Language = isLanguage(stored) ? stored : navigator.language.startsWith("tr") ? "tr" : "en";

export const language = () => current;

export function setLanguage(value: string): void {
  if (isLanguage(value)) {
    current = value;
    localStorage.setItem(STORAGE_KEY, value);
  }
}

export function t(key: Key, values: Record<string, string | number> = {}): string {
  return texts[current][key].replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match));
}

/** Text for a code from the program. Unknown codes are shown as they are. */
export function tCode(group: string, code: string, values?: Record<string, string | number>): string {
  const key = `${group}.${code}`;
  return key in en ? t(key as Key, values) : code;
}

/**
 * Makes text comparable. Turkish has two letters i, and people type both for
 * names like GIMP, so all of them become one. Accents are ignored too.
 */
export function fold(text: string): string {
  return text
    .replace(/[İIı]/g, "i")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}

export function formatSize(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= (unit === 0 ? 1024 : 1023.95) && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : 1;
  const number = new Intl.NumberFormat(current, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${number.format(value)} ${units[unit]}`;
}
