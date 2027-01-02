# Bayterek

Linux için açık kaynak, güvenilir bir temizlik aracı. Şu soruya gerekçeli cevap verir: **"Bu dosya nereden geldi, silebilir miyim?"**

- Ana ad ve paket/depo adı: `bayterek`. "Baiterek" ikinci yazımdır, README'de bir kez anılır.
- Öncelik doğruluk ve güvendir. Yanlış bir kalıntı önerisi, kaçırılmış bir kalıntıdan daha kötüdür.

## Çalışma biçimi

- Proje sahibiyle Türkçe konuş. Kod, yorumlar ve commit mesajları İngilizce olsun.
- Kararları proje sahibi verir. Kodlamadan önce kısa plan sun ve onay al.
- Aşamalar sırayla yapılır, biri bitmeden diğerine geçilmez.
- Emin olmadığın yerde varsayma, sor.
- Her görev ayrı bir commit veya PR olur. Görev sonunda neyi değiştirdiğini ve nasıl deneneceğini Türkçe anlat.
- Yeni bağımlılık eklemeden önce gerekçesini söyle.
- Dosya silen veya taşıyan değişiklikleri ayrıca işaretle.
- Arayüz metinleri çeviriye hazır olsun (Türkçe ve İngilizce).

## İlk sürümün kapsamı

**Var**

- Kullanıcının ev dizini
- Paket kaynakları: pacman ve Flatpak
- Gerekçesi ve güven düzeyiyle kalıntı listesi
- Çöpe gönderme, geri alma, işlem günlüğü
- Önce komut satırı, sonra masaüstü arayüzü

**Yok (sonraya bırakıldı)**

- Kalıcı silme
- Ev dizini dışındaki dosyalar ve root yetkisi
- dpkg, rpm, Snap
- fanotify ile izleme

Bu listedeki bir özelliği proje sahibi istemeden ekleme.

## Teknoloji

- Rust: tarama, kanıt toplama, çöp işlemleri, komut satırı
- SQLite: işlem günlüğü; gerekirse indeks
- Tauri 2 ve TypeScript: yalnızca Aşama 3'ten itibaren

## Lisans

- Proje `GPL-3.0-or-later` ile lisanslanır. Proje sahibi son kararı depo yayımlanmadan önce gözden geçirir.
- İleride ticari lisans da verilebilsin diye GPL veya AGPL kütüphaneleri koda bağlanmaz (örneğin `libalpm` yerine `pacman` komutunun çıktısı okunur). `cargo deny check` Rust bağımlılıklarını denetler.
- LGPL yalnızca sistemde kurulu olup dinamik bağlanan kütüphanelerde (WebKitGTK, GTK, libsoup) serbesttir; programın içine gömülmez.
- MPL-2.0 bağımlılıkları değiştirilmeden kullanılır.
- İlk ticari satıştan önce bu istisnalar bir avukata sorulur.
- Katkı sözleşmesi (CLA) hazır olana kadar dış kod katkısı kabul edilmez.

## Mimari

Paketler `crates/` altında `bayterek-` ön ekiyle durur ve ihtiyaç duyulan aşamada eklenir.

- `core`: tarayıcı, kalıntı kuralları, güven hesabı
- `providers`: paket kaynakları için ortak arayüz; önce pacman ve Flatpak
- `safety`: korumalı yollar ve çöp kuralları. Dosya taşıyan her işlem buradan geçer
- `app`: tarama, onay sonrası kontrol ve çöp akışı. Komut satırı ve arayüz aynı kontrolleri buradan kullanır
- `cli`: `bayterek` komutu
- `ui`: Aşama 3'te eklenir, dosya sistemine doğrudan erişmez

## Değişmez güvenlik kuralları

1. Hiçbir şey otomatik silinmez ve hiçbir öğe önceden işaretli gelmez.
2. Uygulama root olarak çalışmaz; root ile başlatılırsa durur.
3. Dosya taşıyan kod testsiz birleştirilmez.
4. Testler gerçek kullanıcı dosyalarına dokunmaz; geçici dizin veya konteyner kullanır.
5. Sembolik bağlar takip edilmez, ne taramada ne çöpe göndermede.
6. Çöpe göndermeden hemen önce öğenin aygıt numarası, inode'u ve değiştirilme zamanı yeniden kontrol edilir. Değiştiyse işlem yapılmaz.
7. Pakete ait dosyalar kalıntı olarak önerilmez.
8. Paket veritabanı veya Flatpak listesi okunamazsa "kurulu değil" sayılmaz; o kaynağa dayanan sonuç üretilmez.
9. Her işlem, başarısız olanlar dahil, nedeniyle günlüğe yazılır.
10. Hiçbir veri bilgisayardan dışarı gönderilmez.

Çöp, FreeDesktop Trash belirtimine uyar. Öğe çöpe taşınamıyorsa işlem başarısız sayılır; kalıcı silmeye geçilmez.

## Kalıntı tespit kuralları

| Kanıt | Güven |
| --- | --- |
| `~/.var/app/<id>` içinde çalıştırılma izi var, uygulama hiçbir Flatpak kurulumunda (sistem veya kullanıcı) yok | Yüksek |
| Klasör adı, `pacman.log`'da kaldırıldığı görülen ve şu an kurulu olmayan paketin adıyla birebir eşleşiyor, engel yok | Yüksek |
| Ad, kaldırılmış paketten yalnızca büyük/küçük harf veya `-bin`, `-git`, `-desktop` ekiyle ayrılıyor, engel yok | Tahmin |
| Ad, kaldırılmış paketin adını yalnızca içeriyor | Listelenmez |
| Kaldırıldığına dair kanıt yok | Listelenmez |

- Flatpak'ta çalıştırılma izi, `cache`, `config` ve `data` klasörlerinin birlikte bulunmasıdır. Yalnızca klasörün var olması kanıt değildir: KDE'nin `plasma-browser-integration` paketi, hiç kurulmamış tarayıcılar için de `~/.var/app/<id>` oluşturur.
- Flatpak'ta elenen klasörler nedeniyle sayılır: kurulu, başka program oluşturmuş, belirsiz veya okunamıyor.
- Flatpak içerik türleri: `cache` ve `.ld.so` önbellek, `config` ayar, geri kalan her şey kullanıcı verisidir.
- Paketi olmayan dosya kendiliğinden kalıntı değildir. Program AppImage, pip, cargo, npm veya elle kurulmuş olabilir.
- pacman eşleşmesini listelemeyi engelleyenler:
  - Paket, başka bir sürümü (`-git` gibi) veya yerine geçen bir paket kurulu.
  - Adı paketin adı ve tire ile başlayan başka bir paket kurulu (`spotify` için `spotify-launcher`).
  - Aynı adlı program `PATH`'te, Flatpak'ta veya AppImage olarak duruyor ya da kullanıcının menü kısayolunda adı geçiyor.
  - Paketin başka adlı olduğu bilinen komutu duruyor (`helix` için `hx`). Bu tabloya (`known.rs`, `COMMANDS`) yalnızca programın kaynak kodunda veya belgesinde görülen ad eklenir.
  - Bir komut bağı, `PATH` klasörü veya menü kısayolunun komutu klasörün içini gösteriyor.
  - Klasörde paketin kaldırılmasından sonra değişmiş veya diskte oluşmuş bir şey var ya da klasörün tamamı okunamıyor. Bu yüzden yeni diske kopyalanan ev dizininde, kopyadan önce kaldırılan paketlerin klasörleri listelenmez.
  - Klasörü birçok program ortak kullanıyor (`~/.local/share/icons`, `~/.config/Electron` gibi).
- Günlükteki kaldırma tarihi gelecekteyse o satır kanıt sayılmaz.
- Flatpak listesi okunamazsa pacman sonucu da verilmez, çünkü engellerden biri ona dayanır.
- pacman içerik türleri: `~/.cache` önbellek, `~/.config` ayar, `~/.local/share` ve `~/.local/state` kullanıcı verisidir.
- Paket sonradan yeniden kurulmuş, yeniden adlandırılmış veya başka paketle değiştirilmiş olabilir. Yalnızca günlükteki kaldırma satırına değil, şu anki duruma da bak.
- `pacman.log` kısa olabilir veya eksik kalabilir. Günlükte görünmeyen paket için kaldırılma iddiasında bulunma.
- Pacman araması ilk aşamada `~/.config`, `~/.cache`, `~/.local/share` ve `~/.local/state` altındaki uygulama klasörleriyle sınırlıdır.
- Kullanıcının belgeleri, fotoğrafları ve projeleri listeye girmez.

Kalıntı olmayan klasörlerin kaynağı yalnızca bilgi olarak gösterilir:

- Ad eşleşmesi ipucudur, sahiplik kanıtı değildir; ekranda da böyle yazar.
- Bu klasörlerde çöpe gönderme düğmesi çıkmaz. "Kaynağı bilinmiyor" silinebilir demek değildir.
- Kaynak şu sırayla aranır: kurulu paket, program, kaldırılmış paket, ortak masaüstü klasörü, kurulu paketin dosyaları (menü kaydı, `/usr/lib` içindeki program, adı uyan paketin veri klasörü), kullanıcının menü kısayolu, bilinen klasörler tablosu, depodaki paket adı.
- Paket dosyasında yalnızca adın geçmesi yetmez: ad birden çok pakette varsa veya klasörün sahibi başka adlı bir paketse kanıt sayılmaz.
- Bilinen klasörler tablosuna (`known.rs`) yalnızca programın kaynak kodunda veya belgesinde görülen ad, kaynağıyla birlikte eklenir. Tablo programın kurulu olduğunu söylemez.
- Depoda aynı adlı paket olması "kaldırılmış" demek değildir; ekranda da böyle yazar.
- Kalıntıyı engellemek için kullanılan gevşek eşleşmeler (İndirilenler'deki bir dosya adı gibi) "program var" diye gösterilmez.

Her öğede yol, kapladığı alan, kanıt, güven düzeyi ve içerik türü gösterilir:

| İçerik türü | Anlamı |
| --- | --- |
| Önbellek | Genelde yeniden oluşturulabilir |
| Ayar | Program yeniden kurulursa işe yarayabilir |
| Kullanıcı verisi | Oyun kaydı, profil veya anahtar olabilir; ayrıca uyarılır |

Güven düzeyi dosyanın değersiz olduğunu değil, kaldırılmış bir programa ait olduğunu anlatır. İçerik türü bilinmiyorsa kullanıcı verisi gibi davranılır.

## Dosya gezgini (0.2.0)

Aşama 7-10'da eklenir. Temizlik ve gezgin ayrı görünümlerdir; ikisi de aynı düzeni kullanır.

- Düzen: solda tam boy kenar çubuğu (görünümler ve kısa yollar), üstte araç çubuğu, sütun başlıklı liste, ortada damlalar, sağda özellikler. Açık ve Koyu temada bölümler ince çizgiyle ayrılır, kart görünümü kullanılmaz; dar pencerede kenar çubuğu yalnızca simge gösterir.
- Açık ve Koyu temanın görünümü "Canlı renk"tir: dolgun damlalar, köşelerden yayılan dört renkli arka plan.
- Dört tema daha vardır: Yörünge (halkalar; seçilen damla öne gelir), Sıvı krom (açık renkli), Plazma (klasör solda, içindekiler sütunlarda) ve Damlanın içi (açık klasör, içindekileri saran büyük damladır). Görünümleri proje sahibinin onayladığı demoyla birebir aynıdır: su bütün pencereyi kaplar; simge çubuğu, yol, liste, kısa özellikler ve tema düğmeleri cam gibi üzerinde durur. Sıralama, gizli dosyalar ve dosya işlemleri sağ tık menüsündedir; damlalarda resim değil simge bulunur; 1-4 tuşları temayı değiştirir. Proje sahibi bunları sonra düzeltecek, birleştirecek veya eleyecek.
- Bu dört temada yerleşim `looks.ts`, hareket `pool.ts`, suyun çizimi `shader.ts` içindedir; Canlı renk'in suyu `water.ts` içindedir. Sistem bu temaları çizemezse Açık veya Koyu temaya dönülür. Dosya işlemlerinin kuralları bütün temalarda aynıdır.
- Liste, sütun başlığına tıklanarak sıralanır. Sağ bölüm araç çubuğundan kapatılabilir.
- Kısa yolun simgesi klasörün adına değil, `user-dirs.dirs` içindeki türüne bakar.
- Yalnızca ev dizini gezilir. Diskler, USB ve ev dizini dışı sonraya kalır.
- Sayfa yol gönderemez; yalnızca son listedeki bir öğenin numarasını, bir kısa yolun numarasını, üst klasörün derinliğini, taranan bir klasörün veya günlükteki bir işlemin numarasını ya da kullanıcının yazdığı tek bir yeni adı söyler.
- Sembolik bağlar gösterilir ama içine girilmez. Klasörler adım adım, bağ takip etmeden açılır.
- Başka bir disk veya ağ klasörü (bağlama noktası) gösterilir ama ona hiçbir şey sorulmaz, içine girilmez.
- Klasör okunurken kilit tutulmaz ve en son istek geçerlidir; yanıt vermeyen klasör gezgini durdurmaz.
- Tek tık seçer, çift tık veya Enter açar. Liste, damlalar ve özellikler aynı seçimi gösterir.
- Dosya, masaüstünün varsayılan programıyla açılır (`gio`, kabuk yok). Açmadan hemen önce dosyanın listelenen dosya olduğu yeniden kontrol edilir.
- Çalıştırılabilir dosyalar, kabuk ve Windows betikleri, `#!` ile başlayanlar, `.desktop` ve kurulum dosyaları açılmaz; çalıştırma izni olan her dosya da böyle sayılır.
- Resimler sayfada, sırayla çözülür; 24 MiB'den veya 60 megapikselden büyükler gösterilmez. Diske küçük resim yazılmaz.
- Damlaların yeri sıralamaya bağlı değildir; gizli dosyalar en sona eklenir. Hepsi sığmazsa listede (aramada, sıralamada) önce gelenler damla alır.
- Boşluk tuşu resmi büyük gösterir. Klasörün kapladığı alan yalnızca istenince hesaplanır; bağlar ve bağlama noktaları sayılmaz.
- Pencere öndeyken klasörün değişme zamanına birkaç saniyede bir bakılır; değiştiyse yeniden okunur.
- Özelliklerde, taranan klasörlerin kaynağı "Nereden geldi?" başlığıyla gösterilir. Gezginde kalıntı rozeti veya çöp önerisi yoktur; yalnızca Temizlik sekmesine bağlantı verilir.
- Ortadaki damla bulunulan klasördür, çevresindekiler içindekilerdir. Damlanın boyutu dosyada boyutu, klasörde öğe sayısını; rengi dosya türünü gösterir. Gizli dosyalar daha saydamdır.
- Graph adların okunacağı kadar, en çok 150 öğe (dört yeni temada 30) gösterir; kalanı "+N" damlasında toplanır. Listede her zaman hepsi bulunur.
- Çizim WebGL2 ile kütüphanesiz yapılır. WebGL2 yoksa düz canvas'a dönülür.
- Hareket kendiliğinden durur, böylece boştayken işlemci kullanılmaz. Hareketi azaltma ayarına uyulur.
- Dosya işlemleri için ayrı koruma kuralları ve testler yazılır; temizlik için olan çöp kuralları gevşetilmez. Var olan dosyanın üzerine yazılmaz, kalıcı silme yoktur.
- Gezginin koruma kuralları `place.rs`, günlüğü `changes` tablosundadır; temizliğin `protected.rs` kuralları ve `actions` tablosu ayrıdır.
- Anahtarlar, parola depoları, çöp, kurulu Flatpak'lar ve Bayterek'in kendi dosyaları değiştirilmez, içlerine bir şey konmaz. Bunları içeren klasörler, `~/.config` gibi ortak klasörler, `user-dirs.dirs` klasörleri ve bağlama noktaları taşınmaz.
- Başka dosya sistemine taşıma başarısız sayılır. Kopyalayıp silmeye geçilmez.
- Kopya, bitene kadar `.bayterek-copy-<no>` adıyla durur; ancak tamamlanınca asıl adını alır. Ad doluysa `ad (2).uzantı` olur. Yarım kalan kopya çöpe gönderilir. Anahtarlar, parola depoları ve parolaları içeren program klasörleri (`.mozilla`, `.thunderbird`, `.aws`, `.kube`) kopyalanmaz.
- Birden çok öğeyle yapılan işlem tek adımda geri alınır; her öğenin sonucu günlüğe ayrı yazılır.
- Birden çok öğeyi değiştiren komut hepsini tek seferde adlandırır; program işe başlamadan önce hepsini belirler.
- Basılı tutulan tuş işlemi yinelemez. Aramanın gizlediği seçili öğelere işlem uygulanmaz.
- Yarıda kalan işlem sonraki açılışta sonuçlandırılır; anlaşılamayan kayıt temizliği durdurmaz. Kopya sürerken pencere kapatılırsa kopya önce durdurulur.
- Kopyayı geri almak onu çöpe gönderir; kopya bittikten sonra içinde bir dosya değiştiyse veya eklendiyse geri alınmaz.
- Sürüklemek taşır, Ctrl ile sürüklemek kopyalar.
- Açık klasör ortadan kalkarsa en yakın üst klasör açılır.
- Yeni klasörü geri almak, klasör boşsa onu çöpe gönderir.
- Çöpe göndermede yalnızca gizli yerler için onay sorulur; diğerlerinde "Geri al" düğmesi çıkar.
- Gezginde görünen dosyalar kalıntı olarak önerilmez.

## Aşamalar

| Aşama | İş | Bitti sayılması için |
| --- | --- | --- |
| 0 | Rust workspace, testler, CI | Testler geçer |
| 1 | Salt okunur `bayterek scan` | Proje sahibinin sisteminde kalıntılar gerekçesiyle listelenir ve sonuçlar elle kontrol edilir |
| 2 | Çöpe gönderme, geri alma, günlük | Koruma testleri geçici dizinlerde geçer |
| 3 | Tauri arayüzü: liste, ayrıntı paneli, onay ekranı | Tüm akış arayüzden tamamlanır |
| 4 | Arama ve ilişki graph'ı | Seçili öğenin bağlantıları görünür |
| 5 | 3D graph arayüzü: solda arama, ortada graph, sağda özellikler | Tüm akış yeni arayüzden tamamlanır |
| 6 | 0.1.0 yayını: Arch paketi, belgeler, lisans bildirimleri | Paket temiz bir sistemde derlenir, kurulur ve çalışır |
| 7 | Su damlası denemesi: yalnızca görünüm, ayrı sekme | Gerçek pencerede akıcılık ölçülür, proje sahibi görünümü onaylar |
| 8 | Salt okunur dosya gezgini | Ev dizini arayüzden gezilir, hiçbir dosya değişmez |
| 9 | Dosya açma, sağ tık menüsü, küçük resimler | Dosyalar varsayılan programla açılır |
| 10 | Dosya işlemleri: yeni klasör, yeniden adlandırma, kopyalama, taşıma, çöp, geri alma | Koruma testleri geçici dizinlerde geçer |

Aşama 1'de yanlış tahminler çoksa Aşama 2'ye geçilmez, önce kurallar düzeltilir.

## Görevler

**Aşama 0**

- [x] Lisans seçimi: GPL-3.0-or-later
- [x] Git deposu ve Cargo workspace iskeleti
- [x] CI: biçim, lint, test, lisans

**Aşama 1**

- [x] Ortak sağlayıcı arayüzü
- [x] Flatpak sağlayıcısı ve `~/.var/app` kuralı
- [x] pacman sağlayıcısı: kurulu paketler ve `pacman.log` geçmişi
- [x] Kanıt, güven ve içerik türü kuralları
- [x] `bayterek scan` çıktısı
- [x] Sonuçların gerçek sistemde elle doğrulanması (Flatpak: kurulup kaldırılan gerçek bir uygulamayla; pacman: gerçek geçmiş ve yapay ev diziniyle)

**Aşama 2**

- [x] Korumalı yollar ve testleri
- [x] Çöpe gönderme ve son kontrol
- [x] Geri alma ve işlem günlüğü
- [x] Gerçek bir kalıntıyı çöpe gönderip geri alma denemesi

**Aşama 3**

- [x] Ortak `app` katmanı
- [x] Tauri iskeleti: root engeli; sayfanın dosya sistemine, kabuğa ve internete erişimi yok
- [x] Liste ve ayrıntı paneli
- [x] Onay ekranı, geri alma ve geçmiş
- [x] Türkçe ve İngilizce metinler, klavyeyle kullanım
- [x] Arayüzden çöpe gönderme ve geri alma denemesi

**Aşama 4**

- [x] Klasör kaynakları: her klasör için gerekçeli, salt okunur bilgi
- [x] Arama ve filtre
- [x] Seçili öğenin bağlantı listesi ve 2D şeması
- [x] Gerçek sistemde örneklerin elle doğrulanması
- [x] Bilinmeyen klasörler için ek kaynak kanıtları

**Aşama 5**

- [x] 3D graph denemesi (ayrı sekme, kütüphanesiz)
- [x] Proje sahibi görünümü onaylar
- [x] Üç bölümlü beyaz arayüz, koyu tema seçeneği
- [x] Seçim, kamera ve arama sonucunu vurgulama
- [x] Hareketi azaltma ve çöp akışının gerçek pencerede denenmesi
- [x] Klavyenin gerçek pencerede denenmesi

**Aşama 6**

- [x] Menü kaydı, simge, uygulama bilgisi ve kılavuz sayfası
- [x] Üçüncü taraf lisans metinleri (`packaging/third-party-licenses.mjs`)
- [x] Arch paketi (`packaging/arch/PKGBUILD`) ve CI'da kurulum denemesi
- [x] README ve değişiklik günlüğü
- [x] Proje sahibi lisansı gözden geçirir, depoyu herkese açar
- [x] `v0.1.0` etiketi ve GitHub yayını

**Aşama 7**

- [x] Klasör içeriğini salt okunur veren komut
- [x] WebGL2 ile su damlası çizimi ve klasör geçişi
- [x] Gerçek pencerede akıcılık ölçümü
- [x] Proje sahibi görünümü onaylar

**Aşama 8**

- [x] Güvenli klasör okuma, geri/ileri geçmişi, yenileme
- [x] Liste, damlalar ve özellikler; arama, sıralama, gizli dosyalar
- [x] Gezgin ile Temizlik arasında bağlantı
- [ ] Proje sahibi gezgini kendi dosyalarında dener

**Aşama 9**

- [x] Dosyayı varsayılan programla açma ve reddetme kuralları
- [x] Sağ tık menüsü: aç, dosya yöneticisinde göster, yolu kopyala
- [x] Resimlerin damla içinde ve özelliklerde gösterilmesi
- [ ] Proje sahibi kendi programlarıyla dener

**Aşama 10**

- [x] Gezginin koruma kuralları ve testleri
- [x] Yeni klasör, yeniden adlandırma, taşıma, çöp, geri alma
- [x] Damlayı klasöre sürükleme
- [x] Kopyalama
- [x] Çoklu seçim ve tek adımda geri alma
- [x] Kısa yollar (`user-dirs.dirs` klasörleri)
- [ ] Proje sahibi işlemleri dener
