# Telegram AI Bot

[English](README.en.md)

Telegram'dan Gemini ve Claude ile sohbet etmeni sağlayan küçük bir bot. Kendi Cloudflare hesabında, kendi API anahtarlarınla çalışır. Bot sana ve izin verdiğin kişilere cevap verir; başka kimse kullanamaz.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/UtkuBoraEfil/telegram-ai-bot)

## Neler yapabilir

- **Sohbet:** Bota yazarsın, seçtiğin model cevap verir. Her konu (topic) ayrı bir sohbettir ve kendi geçmişini hatırlar.
- **Model seçimi:** `/model` ile her sohbetin modelini seçersin (Gemini ya da Claude).
- **Dosyalar:** Fotoğraf (en fazla 5 MB), PDF (en fazla 10 MB) ve metin dosyası (`.txt`, `.csv`, `.md`, kod dosyaları; en fazla 1 MB) gönderebilirsin. Birlikte gönderdiğin fotoğrafları tek seferde okur. Sohbetin son 3 dosyasını, sonraki 10 mesaj boyunca hatırlar.
- **Sesli mesaj:** Sesli mesajı yazıya çevirir, ne anladığını gösterir ve cevaplar. Bunun için Gemini anahtarı gerekir.
- **İnternet araması:** Model gerektiğinde internette arar ve cevabın altına kaynakları yazar. Claude'da çalışır; Gemini'de ücretsiz anahtarlar aramaya izin vermeyebilir, o zaman bot aramadan cevap verir.
- **Kalıcı talimat:** `/talimat` ile her cevapta geçerli olacak bir talimat yazarsın (örneğin "kısa cevap ver").
- **Silme:** `/sil` o sohbetin geçmişini, `/hepsinisil` bütün verini siler.

## Gerekenler

- Telegram hesabı
- Ücretsiz bir [Cloudflare](https://dash.cloudflare.com/sign-up) hesabı
- Ücretsiz bir [GitHub](https://github.com/signup) hesabı
- En az bir API anahtarı:
  - **Gemini:** [Google AI Studio](https://aistudio.google.com/apikey) → "Create API key". Ücretsiz katmanı var.
  - **Claude:** [Claude Console](https://platform.claude.com/settings/keys) → "Create Key". Kullanmadan önce kredi yüklemen gerekir.

Kurulum için terminal gerekmez.

## Kurulum

1. **Bot oluştur.** Telegram'da [@BotFather](https://t.me/BotFather)'a `/newbot` yaz. Bir ad ve sonu `bot` ile biten bir kullanıcı adı seç. Verdiği token'ı (`123456:ABC...`) bir yere kopyala.
2. **Anahtarlarını al.** Yukarıdaki bağlantılardan Gemini ve/veya Claude anahtarını oluştur.
3. **Yükle.** Bu sayfanın başındaki **Deploy to Cloudflare** düğmesine bas. Cloudflare ve GitHub'a giriş yap. Formda şunları doldur:
   - `TELEGRAM_BOT_TOKEN`: 1. adımdaki token
   - `SETUP_PASSWORD`: kendin uydurduğun uzun bir şifre; bir yere not et
   - `GEMINI_API_KEY`: Gemini anahtarın; yoksa `-` yaz
   - `ANTHROPIC_API_KEY`: Claude anahtarın; yoksa `-` yaz

   **Deploy**'a bas ve bitmesini bekle. Cloudflare sana botunun adresini gösterir (`https://telegram-ai-bot.<adın>.workers.dev` gibi).
4. **Telegram'a bağla.** Tarayıcıda bu adresin sonuna `/setup` ekleyerek aç (`https://telegram-ai-bot.<adın>.workers.dev/setup`). Şifreni gir ve **Kur**'a bas. Bütün satırlar "tamam" olmalı.
5. **Sahibi ol.** Telegram'da botuna `/start şifren` yaz (örneğin `/start benim-uzun-sifrem`). Bot seni sahibi yapar ve şifreli mesajı siler.

Artık bota yazabilirsin. Cevaplar boş ya da bozuk görünüyorsa Telegram'ı güncelle.

## Başkasına izin vermek

İzin vermek istediğin kişi botuna bir mesaj yazar. Sana adını ve kullanıcı adını içeren bir mesaj gelir; **İzin ver** ya da **Reddet**'e basarsın. İzinli kişileri `/izinliler` ile görür, izinlerini oradan kaldırırsın.

Her kişinin sohbetleri ayrı tutulur. Hepsi senin anahtarlarını kullanır, yani harcamaları sana yazılır.

## Harcamayı sınırlamak

- **Günlük mesaj sınırı:** Her kişi günde en fazla 200 soru sorabilir (`DAILY_MESSAGE_LIMIT`).
- **Claude:** [Claude Console](https://platform.claude.com/settings/limits)'da aylık harcama sınırı koy. Yüklediğin kredi bitince istekler durur.
- **Gemini:** Ücretsiz katmanda para harcanmaz. Faturalandırmayı açtıysan [AI Studio Spend](https://aistudio.google.com/spend) sayfasında aylık sınır koy; sınır birkaç dakika gecikmeyle devreye girer.
- **İnternet araması** her aramada ek ücret ve ek okuma maliyeti getirir. İstemiyorsan `WEB_SEARCH` ayarını `off` yap.
- **Dosyalar** o sohbetteki sonraki 10 soruyla birlikte modele yeniden gönderilir; uzun bir PDF her soruyu pahalılaştırır. Claude'da her PDF sayfası yaklaşık 1.500 token tutar: 150 sayfalık bir PDF tek başına 250.000 token eder ve sonraki 10 soruda yeniden sayılır. Dosyayla işin bitince yeni konu aç ya da `/sil` yaz.

## Gizlilik

- Sohbet geçmişin senin Cloudflare hesabında durur. Botu kuran kişi, izin verdiği kişilerin sohbetlerini teknik olarak okuyabilir.
- Gönderdiğin dosyaların içeriği saklanmaz; yalnızca Telegram'daki yeri saklanır ve gerektiğinde Telegram'dan yeniden indirilir.
- Telegram bot sohbetleri uçtan uca şifreli değildir; Telegram sunucuları içeriği görür.
- Google ve Anthropic kendilerine gönderilen içeriği görür ve kendi kötüye kullanım kayıtlarını tutar. Gemini'nin ücretsiz katmanında içerik Google'ın ürünlerini geliştirmek için kullanılabilir.
- Botun kayıtlarına (log) mesaj metni, dosya içeriği, token ya da anahtar yazılmaz.

Bot kişisel kullanım içindir. Herkese açık bir hizmet olarak işletme; Gemini ve Claude kullanım şartları buna izin vermez.

## Ayarlar

Ayarlar GitHub'daki kopyanda, `wrangler.jsonc` dosyasının `vars` bölümündedir. Dosyayı GitHub'da açıp kalem simgesiyle düzenle ve kaydet (**Commit changes**). Cloudflare yeni ayarlarla botu birkaç dakika içinde kendiliğinden yeniden yükler.

| Ayar | Varsayılan | Ne işe yarar |
|---|---|---|
| `MODELS` | 4 model | `/model` menüsündeki modeller. `id` sağlayıcının model adıdır, `label` menüde görünen addır. |
| `DEFAULT_MODEL` | boş | Kişi henüz model seçmediyse kullanılan model. Boşsa listedeki ilk kullanılabilir model. |
| `TITLE_MODEL` | boş | Konu başlıklarını yazan model. Boşsa listedeki ilk kullanılabilir model. |
| `HISTORY_MAX_MESSAGES` | `40` | Modele gönderilen en fazla eski mesaj sayısı. |
| `DAILY_MESSAGE_LIMIT` | `200` | Kişi başına günlük soru sınırı. `0` sınırsız. |
| `THINKING_EFFORT` | `low` | Modelin ne kadar düşüneceği: `low`, `medium`, `high`. |
| `RETENTION_DAYS` | `0` | Bu kadar gün dokunulmayan sohbetler kendiliğinden silinir. `0` kapalı. |
| `WEB_SEARCH` | `on` | İnternet araması. Kapatmak için `off`. |

Anahtarları ve şifreyi değiştirmek için: Cloudflare panelinde **Workers & Pages** → botun → **Settings** → **Variables and Secrets**.

## Güncelleme

1. GitHub'daki kopyanda **Actions** sekmesine gir, soldan **Update the bot**'u seç ve **Run workflow**'a bas.
2. İş bitince üstüne tıkla; özetteki bağlantıyı aç. Yeni sürümdeki değişiklikleri görürsün.
3. **Create pull request**, ardından **Merge pull request**'e bas. Cloudflare yeni sürümü birkaç dakika içinde yükler.

Sohbetlerin ve izinler silinmez. Özet "You already have …" diyorsa zaten en yeni sürümdesin.

`wrangler.jsonc` dosyasında yaptığın bir değişiklik yeni sürümle çakışırsa işlem durur ve nedenini yazar. O zaman değişikliğini geri al, güncellemeyi yeniden çalıştır ve değişikliğini yeniden yap.

Güncelleme, yeni sürüm güncelleme iş akışının kendisini değiştirdiği için durursa güncellemeyi bilgisayarından elle yap:

1. GitHub'daki kopyanı bilgisayarına klonla, sonra `git remote add upstream https://github.com/UtkuBoraEfil/telegram-ai-bot.git` ve `git fetch upstream --tags` komutlarını çalıştır.
2. `git merge --no-edit v1.2.3` komutunu çalıştır; `v1.2.3` yerine asıl deponun etiketlerindeki en yeni sürümü yaz.
3. `git push origin main` komutunu çalıştır. Cloudflare yeni sürümü birkaç dakika içinde yükler.

Güncelleme kopyanın asıl depoyla ortak geçmişi olmadığını söylerse botu **Deploy to Cloudflare** düğmesiyle yeniden kur ve `wrangler.jsonc` içindeki ayarlarını eski kopyadan yenisine aktar.

## Sorun giderme

- **Cevaplar boş ya da bozuk görünüyor:** Telegram'ı güncelle.
- **"Bu bot henüz kurulmadı":** Kurulumun 4. ve 5. adımlarını yap.
- **Gemini "bölgende kullanılamıyor" gibi bir hata veriyor:** Cloudflare botu sana yakın bir veri merkezinde çalıştırır; o yerden Gemini kullanılamıyor olabilir. `wrangler.jsonc` dosyasına en üst düzeyde `"placement": { "region": "gcp:us-central1" }` satırını ekle ve kaydet.
- **"API anahtarı geçersiz" ya da "kredi bitmiş":** Anahtarını ya da kredini sağlayıcının sitesinden kontrol et, Cloudflare'de anahtarı güncelle.
- **Şifreyi unuttum:** Cloudflare panelinde `SETUP_PASSWORD` değerini yenisiyle değiştir.

## Lisans

[MIT](LICENSE)
