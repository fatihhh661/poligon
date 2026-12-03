# Atış Talimatı ve Brifing Videosu — Tasarım

Tarih: 03.12.2026 · Durum: kullanıcı kararları işlendi; uygulama için kullanıcının "başla" demesi bekleniyor

## 1. Amaç (neden)

Poligon Pro'nun asıl amacı, eğitmenin hayal ettiği atış parkurunu çizip çıktısını alması. Bu güncellemeyle çıktının en önemli türü eklenir: **parkuru koşacak operasyonel birliğe, parkurdan önce izletilecek görsel atış talimatı.**

Asker poligona geldiğinde parkuru zaten bilmeli:
- nereden başlayacağını,
- hangi noktaya hangi yürüyüşle (yürü/koş) gideceğini,
- hangi noktada hangi duruşa geçeceğini (ayakta, diz, alçak, yüzüstü),
- hangi hedeflere kaçar fişek atacağını,
- nerede şarjör değiştireceğini,
- hangi hedefin dost/sivil olduğunu, vurulmayacağını,
- nerede bitireceğini, emniyet işlemlerini.

Video bir "gezi videosu" değil, **talimatın görselleştirilmesi.** Kamera dolaşımı bu talimatı göstermenin aracı.

## 2. Hedefler

1. Eğitmen, parkuru çizdikten sonra editörde bir **Atış Talimatı** listesi oluşturur. Bunu çoğunlukla haritada nokta ve hedeflere tıklayarak yapar, yazı yazmak gerekmez.
2. Tek tuşla bu listeden **brifing videosu** (MP4) oluşur. Kamera adımdan adıma kendisi gider; ekranda adım yazısı, parlayan hedefler, fişek sayıları, koşu yolu okları, "ŞARJÖR DEĞİŞTİR" ve dost hedef uyarıları görünür. Video sonunda özet kartı çıkar.
3. Aynı listeden yazdırılabilir **Talimat Kartı** (PDF) çıkar: kuşbakışı plan ve numaralı adımlar.
4. Editörde **serbest kamera modu**: eğitmen kamerayı "elinde" gibi parkurun içinde uçurarak dolaşır ve istediği an video kaydı alır. Bu, otomatik videonun yanında serbest ek çekim içindir.
5. Liste parkur dosyasıyla (`.parkur`) birlikte kaydedilir ve yüklenir.
6. Program talimatla parkur arasındaki tutarsızlıkları uyarır.

## 3. Hedef olmayanlar (bu güncellemede yok)

- Sesli anlatım ya da yapay ses. Talimat ekrandaki yazılarla aktarılır; ses sonra eklenebilir.
- Gerçek zamandan bağımsız, kare kare "fotogerçekçi render modu". Ayrı bir iş; şimdilik mevcut gerçek zamanlı kayıt kullanılır.
- Çok atıcılı (takım) parkurlar.
- Hareketli hedefler.

## 4. Başarısızlık sayılacak durumlar

Teknik olarak çalışsa bile şunlar olursa bu iş başarısızdır:
- Videoyu izleyen asker bir adımı kaçırabiliyor ya da yanlış anlıyorsa: yazılar çok hızlı geçiyor, küçük kalıyor, hedef hangisi belli değil.
- Talimat oluşturmak eğitmeni uğraştırıyorsa: her adım için çok sayıda alan doldurmak gerekiyorsa.
- Mevcut özelliklerden biri bozulursa: editör, Oynama Modu, tekrar izleme, kayıt/yükleme, mevcut bakış açıları ve PNG çıktısı.
- Eski `.parkur` dosyaları açılmazsa. Talimat alanı yoksa boş liste kabul edilir.

## 5. Kısıtlar

- Mevcut altyapı korunur: Electron 33, Three.js r170, mevcut editör (`src/editor.js`), etiket sistemi (`src/labels.js`; hedefler H1, H2…, dost D1…, noktalar etiketli), görüntü işleme zinciri, Oynama Modu (`src/play.js`).
- Arayüz Türkçe; mevcut görsel dile uyar (`app/style.css`, `src/ui.js`, `src/icons.js`). Yeni panel mevcut sağ panel / kenar çubuğu düzenine oturur, menüler yeniden tasarlanmaz.
- Video kaydı için mevcut `MediaRecorder` + `save-video` IPC altyapısı kullanılır (`play.js` `startRec`, `electron/main.js`).
- Hedef bilgisayar: RTX 3060 dizüstü. Brifing videosu Yüksek kalitede 1080p, en az 30 fps akıcı kaydedilmeli.
- Kullanıcının kuralı: mevcut mekanikler bozulmaz, basit ya da "atari" gibi görünen bir sonuç kabul edilmez.

## 6. Yaklaşımlar

| Yaklaşım | Nasıl | Artı | Eksi |
|---|---|---|---|
| **A. Adım listesi (seçildi)** | Eğitmen talimatı listeye girer; video ve PDF listeden üretilir | Tutarlı, eksiksiz, tekrar kullanılabilir; değişiklikte video tek tuşla yenilenir; PDF de çıkar | Önce listenin doldurulması gerekir |
| B. Kayıt sırasında anlatım | Eğitmen serbest kamerayla gezerken ekrana not düşer | Hızlı, doğal | Her video baştan çekilir, yazılı talimat çıkmaz, unutulan adım fark edilmez |
| C. Otomatik çıkarım | Program sırayı nokta ve hedeflerin konumundan tahmin eder | Sıfır emek | Eğitmenin niyetini bilemez (hangi hedefe kaç fişek, nerede şarjör değiştirileceği); yanlış talimat riski |

Kullanıcı **A**'yı seçti. B'nin güçlü yanı serbest kamera modu olarak eklenir (Hedef 4). C'den yalnızca "taslak öner" kolaylığı alınabilir (yapıcıya bırakıldı, bkz. §9).

## 7. Tasarım

### 7.1 Veri modeli

Parkur durumuna `talimat` alanı eklenir (`editor.js` `emptyState` / `normalizeState`; yoksa `[]`):

```js
talimat: [
  { id, tur: 'basla',   nokta: '<itemId>', not?: '' },
  { id, tur: 'hareket', nokta: '<itemId>', yuruyus: 'yuru' | 'kos' },
  { id, tur: 'durus',   durus: 'ayakta' | 'diz' | 'alcak' | 'yuzustu' },
  { id, tur: 'atis',    hedefler: [{ hedef: '<itemId>', atim: 2 }, ...], dostlar?: ['<itemId>'], not?: '' },
  { id, tur: 'silah',   silah: 'tufek' | 'tabanca' | 'pompali' | 'diger' },   // silah değiştir
  { id, tur: 'sarjor' },
  { id, tur: 'bekle',   sure?: 3, not: 'Emniyete al' },
  { id, tur: 'bitis',   not?: '' },
]
```

- Hedef ve nokta, **öğe kimliğiyle** bağlanır. Ekranda etiketiyle görünür (H1, 1. Kutu…); öğe taşınırsa talimat bozulmaz. Öğe silinirse ilgili adım uyarıyla işaretlenir.
- Talimat geri al/ileri al sistemine dahildir.

### 7.2 Talimat paneli (editör)

Kenar çubuğunda yeni sekme: **"Atış Talimatı"**. Görünüm:

```
ATIŞ TALİMATI                       [▶ Önizle] [🎬 Video] [📄 Kart]
 1  ▸ Başla — Başlangıç Noktası
 2  🏃 Koş → 1. Kutu
 3  ⤓ Diz çök
 4  ◎ Atış — H1 ×2, H2 ×2
 5  ⟳ Şarjör değiştir
 6  🏃 Koş → 2. Kutu (Pencereli Paravan)
 7  ◎ Atış — H3 ×3        ⚠ D1 dost — atma
 8  ■ Bitiş — Silahı emniyete al
 [+ Başla] [+ Hareket] [+ Duruş] [+ Atış] [+ Şarjör] [+ Silah] [+ Bekle] [+ Bitiş]
```

- **Tıklayarak seçim:** "+ Hareket" denince sahne seçim moduna geçer; bir atış noktasına tıklanır. "+ Atış" denince hedeflere tıklanır, her hedefin yanında fişek sayısı (varsayılan: hedefin kendi "Atım sayısı" ayarı) +/− ile ayarlanır.
- **Dost/sivil uyarısı (kullanıcı kararı):** uyarı yalnızca o adımda gerçekten bir dost/sivil hedef varsa gösterilir; yoksa hiçbir uyarı yazılmaz (gereksiz "dost hedef yok" ya da genel uyarı yok). Eğitmen atış adımını kurarken ilgili dost hedeflere de tıklar (`dostlar`). Program, o atış noktasından görünen dost hedefleri öneri olarak vurgulayabilir ("bu noktadan D1 görünüyor, eklensin mi?"), ama kendiliğinden eklemez; son karar eğitmenindir.
- **Silah değiştir (benim önerim, kullanıcı kabul etti):** "+ Silah" adımı tüfek → tabanca gibi geçişleri tanımlar. Listenin başındaki silah, parkur bilgisindeki silahtan (`bilgi.silah`) gelir; "Tabanca + Tüfek" seçiliyse tüfekle başlanır.
- Adımlar sürükle-bırak ile sıralanır; tıklanınca sahnede ilgili nokta veya hedef vurgulanır, kamera oraya döner.
- Adım ikonları mevcut ikon setinden (`src/icons.js`).
- Sahnede talimat yolu çizilir: noktalar arasında numaralı oklar; atış adımında noktadan hedeflere ince çizgiler ve "×2" rozetleri. Panel açıkken görünür.

### 7.3 Doğrulama (mevcut analize eklenir)

`editor.analyze()` uyarı listesine eklenir:
- Talimattaki toplam atım ↔ hedeflerin "Atım sayısı" toplamı farklı (bilgi).
- Hiç atış adımında geçmeyen hedef (uyarı).
- Dost/sivil hedef bir atış adımına eklenmiş (hata).
- Atış adımı hedefleri mevcut emniyet açısı / çelik hedef asgari mesafe kontrollerine takılıyor (hata; mevcut kontroller o nokta için çalıştırılır).
- "Başla" ya da "Bitiş" yok; silinmiş öğeye bağlı adım var (uyarı).
- Şarjör kapasitesi aşımı: iki şarjör değiştirme (ya da silah değiştirme) arasında atılan fişek, o anki silahın kapasitesini aşıyorsa uyarı. Kapasiteler: tüfek 30, tabanca 15 (Oynama Modu'ndaki değerler), pompalı 8. "Diğer" silahta kapasite parkur bilgisinde girilen değerden alınır; girilmemişse bu kontrol yapılmaz.

### 7.4 Brifing videosu

"🎬 Video" düğmesi bir ayar penceresi açar: çözünürlük (1080p / 1440p / 4K), hız (yavaş / normal), asker canlandırması (açık/kapalı, §7.6), başlık (parkur adı ve birlik; mevcut `bilgi` ve ayarlardan). Sonra kayıt kendiliğinden yürür.

**Yönetmen (otomatik kamera) akışı:**
1. **Açılış (≈5 sn):** parkur üstünden yükselen genel bakış; başlık kartı (parkur adı, birlik, tarih, toplam atım, hedef sayısı, tahmini süre).
2. **Genel plan (≈4 sn):** kuşbakışı, tüm talimat yolu numaralı oklarla çizilmiş.
3. **Her adım için:**
   - *Hareket:* kamera, bir önceki noktadan yeni noktaya giden yolu takip eder; yol oku çizilir; alt yazı "ADIM 2 — 1. KUTUYA KOŞ".
   - *Duruş:* kamera noktaya yaklaşır; "DİZ ÇÖK" yazısı ve duruş ikonu.
   - *Atış:* kamera atıcı gözünden hedeflere döner; her hedef sırayla parlar, üstünde "×2" rozeti çıkar; yazı "H1'E 2 FİŞEK · H2'YE 2 FİŞEK". O adımda işaretlenmiş dost/sivil hedef varsa kırmızı çerçeve ve "D1 DOST — ATMA"; yoksa hiçbir uyarı gösterilmez.
   - *Silah:* ara kart "TABANCAYA GEÇ" (≈2 sn).
   - *Şarjör:* belirgin tam ekran ara kart "ŞARJÖR DEĞİŞTİR" (≈2 sn).
   - *Bekle / Bitiş:* yazı ve not.
4. **Kapanış (≈6 sn):** özet kartı (tüm adımların numaralı listesi).

**Okunabilirlik kuralları (başarı ölçütü):**
- Her yazı en az 2,5 sn ekranda kalır; hız "yavaş" seçilirse 1,5 kat uzar.
- 1080p'de yazılar en az 48 px; yüksek kontrastlı, yarı saydam koyu bant üzerinde.
- Aynı anda tek adım anlatılır.

**Kayıt:** mevcut `MediaRecorder` altyapısıyla kayıt alınır, dosya mevcut `save-video` ile kaydedilir. Yazılar ve rozetler sahne üstü katmanında çizilir; mevcut HUD tuval yöntemi (`play.js` `drawHud`) ya da etiket sistemi kullanılabilir, karar yapıcıya bırakılmıştır. Kayıt sırasında editör arayüzü gizlenir.

**Önizleme:** "▶ Önizle" aynı akışı kayıt yapmadan oynatır; ileri/geri adım atlanabilir.

### 7.5 Serbest kamera modu

Editörde yeni bakış: **"Serbest Kamera"**. Mevcut 1–6 bakış kısayollarının yanına 7 tuşu ya da bir düğme.
- W/A/S/D ileri/yana, Q/E (veya Space/Ctrl) aşağı/yukarı, fare ile bakış (imleç kilidi), tekerlek ile hız, Shift ile hızlı.
- Kamera hareketi yumuşatılır (ivme/sönüm). Elde kamera hissi için isteğe bağlı hafif sallantı.
- Kamera yere ve engellerin içine girmez.
- **K** ile kayıt başlar/durur (Oynama Modu'yla aynı tuş); kayıt sırasında ekranın köşesinde "● KAYIT" ve süre görünür, arayüz gizlenir.
- Talimat yolu ve rozetler isteğe bağlı olarak görünür (T tuşu).
- Esc ile editöre dönülür.

### 7.6 Asker canlandırması (isteğe bağlı aşama)

Video ayarında "asker canlandırması" açıksa, asker talimatı sırayla uygular: noktaya koşar/yürür, duruşa geçer, hedeflere sırayla ateş eder, şarjör değiştirir. Bunun için Oynama Modu'na bir **otomatik pilot** eklenir: mevcut hareket, duruş, ateş ve şarjör değiştirme işlevleri talimattan sürülür, klavye yerine. Kamera, bu durumda mevcut tekrar izleme kameralarını (sinematik/omuz/yan) talimata göre seçer.

Bu, en büyük ve en riskli parçadır; diğer aşamalar bitip kullanıldıktan sonra yapılır. Açık değilse video, askersiz, sadece kamera ve yazılarla yapılır.

### 7.7 Talimat kartı (PDF)

"📄 Kart" düğmesi tek sayfalık A4 çıktı üretir:
- Üstte başlık: parkur adı, birlik, tarih, logo (mevcut ayarlardan).
- Solda talimat yolu çizilmiş kuşbakışı plan (mevcut PNG çıktısı altyapısı).
- Sağda numaralı adımlar ve toplamlar (atım, hedef, tahmini süre).
- Dost uyarıları yalnızca ilgili adımın satırında (varsa).
- Parkur bilgisindeki mevcut yazılı alanlar (başlangıç işareti, silah durumu, prosedür, notlar) silinmez; kartta ve videonun başlık/kapanış kartında gösterilir. Adım listesi bu alanların yerine geçmez, yanında durur (benim kararım).

Electron'un `webContents.printToPDF` özelliğiyle, gizli bir sayfadan PDF üretilir. Yeni bir IPC (`save-pdf`), mevcut `save-png` örneğine göre eklenir.

## 8. Aşamalar ve tahmini süre

Her aşama tek başına kullanılabilir ve ayrı commit edilir.

| Aşama | İçerik | Tahmini iş |
|---|---|---|
| 1 | Veri modeli, Talimat paneli, tıklayarak seçim, sahnede yol çizimi, kayıt/yükleme, doğrulama | 1 çalışma oturumu |
| 2 | Brifing videosu: yönetmen, yazı katmanı, önizleme, kayıt | 1 oturum |
| 3 | Serbest kamera modu ve kaydı | yarım oturum |
| 4 | Talimat kartı PDF | yarım oturum |
| 5 | (İsteğe bağlı) Asker canlandırması / otomatik pilot | 1–2 oturum |

Toplam: 1–4. aşamalar yaklaşık 3 çalışma oturumu, 5. aşama ayrıca. Her aşamadan sonra kullanıcı laptopta dener; görsel ayarlar (yazı boyu, kamera hızları) gerçek ekran kartında yapılır.

## 9. Yapıcıya bırakılanlar

- Panelin tam yerleşimi ve ikonların seçimi (mevcut görsel dille uyumlu olmak şartıyla).
- Yazı katmanının teknik yöntemi (HUD tuvali, CSS katmanı ya da sahne içi etiket).
- Kamera geçiş eğrileri ve süreleri (§7.4'teki asgari süreler korunarak).
- "Taslak öner" kolaylığı: atış noktalarına yakınlığa göre otomatik ilk talimat taslağı. Yapılırsa eğitmen düzenler; zorunlu değil.
- Serbest kamera tuş atamalarında mevcut kısayollarla çakışma çıkarsa uygun alternatif.

## 10. Doğrulama (bitti sayılmadan önce)

- Eski bir `.parkur` dosyası açılıyor, talimatsız çalışıyor; talimatlı dosya kaydedilip yeniden açılınca birebir aynı.
- Örnek parkurda (`src/sample.js`) 8 adımlık talimat girilip video oluşturuluyor; her adımın yazısı en az 2,5 sn görünüyor (kare görüntüleriyle kanıt).
- Doğrulama uyarıları her kural için tetikleniyor (dost hedefe atış, şarjör aşımı vb.).
- Dost işaretli olmayan adımlarda videoda ve kartta hiçbir dost uyarısı çıkmıyor; işaretli adımda çıkıyor.
- Silah değiştir adımından sonra şarjör kapasitesi yeni silaha göre hesaplanıyor.
- Serbest kamerayla 20 sn kayıt alınıp MP4 açılıyor.
- PDF tek sayfa, plan ve adımlar okunur.
- Mevcut özellikler bozulmadı: editör, Oynama Modu, tekrar izleme, PNG, bakış açıları.
- Bulutta GPU olmadığı için akıcılık (fps) ve 4K kayıt laptopta doğrulanır; doğrulanmayan madde "doğrulandı" diye raporlanmaz.
