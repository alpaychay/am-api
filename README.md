# Alight Motion Template API (video preview + ganti foto)

Tanpa API key semua endpoint terbuka. Kalau secret API_KEY diset, hanya POST/DELETE /api/templates yang butuh key (x-api-key atau ?key=).

## 1. Daftarkan template (sekali per template)
Export template dari Alight Motion jadi MP4 (pakai foto contoh). Tentukan posisi foto
sebagai pecahan 0..1 dari ukuran video: x,y (pojok kiri atas), w,h. start/end (detik) opsional.

curl -X POST "$HOST/api/templates" -H "x-api-key: $KEY" \
  -F "link=https://alightcreative.com/am/share/u/.../p/..." \
  -F 'slots=[{"x":0.1,"y":0.1,"w":0.8,"h":0.5}]' \
  -F "video=@template.mp4"

## 2. Kirim link -> info + video
GET /api/template?url=<link>      -> title, thumbnail, video, slots
GET /api/template/video?url=<link> -> stream mp4

## 3. Ganti foto
curl -X POST "$HOST/api/render?url=<link>" -H "x-api-key: $KEY" \
  -F "photo=@fotoku.jpg" -o hasil.mp4
(1 foto dipakai di semua slot; atau kirim 'photo' sebanyak jumlah slot, urut)

## Deploy Fly.io
fly apps create NAMA-UNIK   (lalu samakan "app" di fly.toml)
fly volumes create template_data --size 1 --region sin
fly secrets set API_KEY=kuncirahasia
fly deploy --ha=false
