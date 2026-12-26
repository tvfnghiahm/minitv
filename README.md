# MiniTV — Self-hosted streaming prototype v0.4

Prototype full-stack dành cho Ubuntu Server / ESP32. Backend thực tế dùng Node.js + FFmpeg; web là HTML/CSS/JS độc lập, không cần bundler hoặc npm dependencies. Không phụ thuộc dịch vụ cloud.

## 1. Chạy nhanh trên Ubuntu

Cần Node.js >= 20 (có thể dùng nvm), FFmpeg và ffprobe.
```bash
sudo apt update
sudo apt install -y ffmpeg
node -v
ffmpeg -version
cd minitv
npm start
```
Mở http://127.0.0.1:3000 trên máy chạy backend. Không cần npm install.

Nếu đang phát triển trên laptop và chạy backend ở Ubuntu Server, mở SSH tunnel từ laptop:
```bash
ssh -L 3000:127.0.0.1:3000 <user>@<IP-server>
```
Sau đó mở http://localhost:3000 trên laptop. Nếu port 3000 đang được sử dụng, chạy `PORT=3001 npm start` và đổi port tương ứng.

Để ESP32 hoặc thiết bị trong **mạng LAN cá nhân tin cậy** truy cập:
```bash
HOST=0.0.0.0 PORT=3000 npm start
```
Trình duyệt/ESP32 truy cập qua địa chỉ LAN IP của server, ví dụ http://192.168.1.50:3000. Không mở port ra Internet hoặc Cloudflare Tunnel vội; prototype chưa có authentication, authorization, bảo vệ nguồn URL khỏi SSRF đầy đủ hoặc giới hạn người dùng. Chỉ dùng trong mạng riêng có firewall. Các endpoint nguồn có thể yêu cầu server kết nối IP nội bộ khi có URL tin cậy; không cho người lạ cấu hình.

### Option Docker

```bash
docker compose up --build
```
Compose bind 127.0.0.1 mặc định. Để dùng LAN, chỉnh mapping port thành `<IP-LAN-server>:3000:3000` và kiểm soát firewall. `media/` được mount read-only. Dữ liệu kênh lưu trong named volume.

## Mới trong v0.4 — Streaming lifecycle

- Chuyển kênh khi đang xem: chọn kênh mới nhất sẽ huỷ phiên cũ, đợi process cũ giải phóng slot và tạo phiên mới.
- FFmpeg / FFprobe có giới hạn và hàng đợi riêng. Session kết thúc được lưu history có giới hạn, không còn chiếm quota session đang hoạt động.
- Cache FFprobe thành công, chống probe trùng và dọn dẹp khi client ngắt kết nối.
- Web có AbortController, kiểm soát request theo sequence, retry giới hạn và trạng thái buffering/switching/reconnecting.
- Giữ nguyên API MJPEG, PCM tùy chọn đã có trên main và header X-PTS-Ms. Thêm profile esp32-low (320×240/12 fps).
- Xem [audit, kết quả stress test và hướng dẫn deployment/rollback](docs/streaming-v0.4.md).

### Cấu hình tùy chọn

| Environment variable | Mặc định | Ý nghĩa |
| --- | ---: | --- |
| MAX_STREAMS | 2 | Số process FFmpeg đang chiếm slot |
| MAX_PROBES | 2 | Số process FFprobe tối đa |
| MAX_PENDING | 8 | Hàng đợi tối đa cho từng pool |
| MAX_SESSIONS | 32 | Phiên chưa kết thúc, gồm ready và probing |
| STREAM_WAIT_MS | 5000 | Thời gian chờ slot |
| READY_TTL_MS | 60000 | Phiên ready chưa dùng sẽ hết hạn |
| PROBE_TTL_MS | 120000 | Cache kết quả probe thành công |
| PROBE_TIMEOUT_MS | 14000 | Timeout FFprobe |
| STREAM_STALL_MS | 18000 | Timeout không có dữ liệu video |
| FFMPEG_THREADS | 2 | Threads encoder FFmpeg (không phải giới hạn tổng mọi OS thread) |

Giữ MAX_STREAMS=2 trên máy i3/8GB trước khi đo thực tế. HTTP 429 vẫn có thể
xảy ra khi tải đồng thời thật sự vượt giới hạn, nhưng không còn bị tính do
session đã dừng. Tất cả endpoints quản trị vẫn chỉ phù hợp mạng LAN tin cậy.

## Mới trong v0.3 — All-In-One-IPTV

Nguồn: https://github.com/khanh71/All-In-One-IPTV/blob/main/http-iptv.m3u

Preset `presets/all-in-one-iptv.json` đã được cập nhật từ playlist người dùng cung cấp ngày 2026-12-27: đủ 76 mục (12 VTV, 14 HTV, 50 Địa phương). 11 URL có nhãn DRM được giữ nguyên dưới dạng metadata và đánh dấu cảnh báo; nhãn hostname không chứng minh luồng có hay không có DRM. Không hỗ trợ bypass DRM. Chưa kiểm tra khả năng phát của bất kỳ URL nào. Nút tải mới từ GitHub vẫn là nguồn tuỳ chọn, với bộ lọc URL có nhãn DRM như trước.

1. Bấm **Import M3U**. Preview tự mở với danh sách đã đóng gói, không cần kết nối GitHub.
2. Lọc nhóm/tên, chọn kênh hoặc bấm **Chọn tất cả hiện tại**. Chỉ chọn nguồn mà bạn có quyền sử dụng và chuyển tiếp.
3. Xác nhận quyền rồi bấm **Import kênh đã chọn**. Kênh mới xuất hiện ngay với trạng thái Chưa kiểm tra. Có thể test từng kênh bằng nút Kiểm tra nguồn.
4. Nếu muốn cập nhật danh sách từ nhánh main của repo, bấm **Tải mới từ GitHub**. Backend chỉ tải metadata playlist từ URL raw cố định. Không tải stream, logo, EPG, cookie, header bypass hay playlist lồng nhau. Nếu Internet không cho truy cập GitHub, bấm **Bản có sẵn** hoặc tải file Raw và nhập thủ công.
5. Mặc định không ghi đè kênh đã có URL. Bật **Cập nhật URL cho kênh từng import** để thay URL khác của những kênh trùng tên đã nhập từ playlist. Kênh tạo thủ công, demo hoặc file được giữ nguyên. Danh sách kênh không tự xóa.

Nâng cấp từ v0.1/v0.2: backup `data/`, dừng backend, giải nén v0.3 và giữ nguyên `data/channels.json` và `media/`. Nếu chạy Docker Compose, giữ volume `minitv-data` rồi chạy `docker compose up --build -d`. Không dùng `docker compose down -v` nếu muốn giữ danh sách cũ.

API:
- POST /api/playlists/preview — {mode:"preset"} (snapshot offline), {mode:"github"} (tải repo), hoặc {mode:"paste",text:"..."}; mode "gist" cũ vẫn hỗ trợ để tương thích. Với preset/github, tùy chọn `replaceImported:true` cho phép cập nhật kênh đã nhập.
- POST /api/playlists/import — {previewId,selected:[entryId,...],authorized:true}. Preview hết hạn sau 10 phút. Kênh chỉ lưu khi chọn và xác nhận.

### Thay toàn bộ danh sách IPTV

Sau khi pull code và restart server, vào **Import M3U → Bản có sẵn → Thay toàn bộ danh sách IPTV**. Preview chọn đủ 76 kênh. Xác nhận quyền sử dụng, nhấn **Thay toàn bộ IPTV** và xác nhận lần nữa.

Backend giữ kênh demo và nguồn file cá nhân, thay các kênh URL cũ bằng đúng toàn bộ playlist, giữ ID kênh cùng tên nếu có và bỏ trạng thái đã kiểm tra cũ. Tạo backup `data/channels-backup-*.json` trước khi ghi database mới, không đưa backup lên Git. Nếu DATA_DIR tùy chỉnh, backup nằm trong thư mục đó. Không ghi đè database khi chỉ pull code hoặc restart. Preview bị từ chối nếu playlist thiếu/trùng mục hoặc database đã thay đổi sau preview.

API: POST /api/playlists/preview với `{mode:"preset",replaceAll:true}`; POST /api/playlists/import với `{previewId,selected:[all IDs],authorized:true,replaceAll:true}`. Có thể dùng mode paste với playlist do bạn cung cấp. Nếu cần rollback, dừng service, copy đúng file backup thành channels.json rồi restart.

## 2. Test trước, chưa cần mua mạch

1. Mở web, chọn Motion test hoặc Color bars (hình ảnh tổng hợp có chủ đích, không âm thanh).
2. Chọn **Web · 640 × 360** và bấm Phát kênh. Dùng Chrome/Edge có MSE + H.264. Video phát qua fMP4, có nút điều khiển của browser. Nếu autoplay bị chặn, nhấn Play trên video.
3. Bấm Dừng; chọn **ESP32 · 320 × 240**, phát tiếp. Đây là multipart MJPEG thật, không phải ảnh mockup.
4. Quan sát profile, CPU, RAM, bitrate và số lượng tiến trình đang phát.
5. Muốn thêm kênh thật: bấm kênh VTV/HTV chưa có nguồn hoặc Thêm kênh. Điền URL trực tiếp HTTP(S), ví dụ URL HLS (.m3u8) được nhà cung cấp cho phép hoặc file cá nhân. Kiểm tra nguồn, rồi phát.
6. **Danh sách URL có sẵn trong playlist preset; chỉ được ghi vào database sau khi import.** Sử dụng nguồn trực tiếp được phép phát lại; không lấy luồng DRM, token trái phép hay trang web nhúng player. Việc xem miễn phí trên một website không tự động cấp quyền restream. Không crawl tự động.
7. Có thể test file cá nhân được quyền sử dụng: chép `clip.mp4` vào `media/`, tạo kênh kiểu File với tên `clip.mp4`. File video được loop trong lúc phát.

## 3. Kỹ thuật

- Input HTTP(S) HLS/MP4/TS hoặc file local hợp lệ → ffprobe kiểm tra video/audio → FFmpeg.
- Web output: H.264 baseline level 3.1 / AAC (nếu có track audio) muxed fragmented MP4 → fetch streaming + MediaSource trong frontend. Video demo không có audio. Không phải HLS output.
- ESP32 output: multipart MJPEG HTTP, video-only, profile 240×240 15 FPS / 320×240 20 FPS / 480×320 15 FPS. Giữ aspect ratio, padding đen nếu cần.
- Mỗi stream session khởi tạo một FFmpeg process khi request URL media; không mở encoder cho những kênh không xem. Giới hạn 2 process đồng thời, dừng khi disconnect, timeout khi không nhận frame; session chờ mở hết hạn sau khoảng 60 giây. Session là URL dùng một lần.
- JSON database lưu trong data/channels.json. Chỉnh sửa bằng web hoặc API. URL nguồn không có login; có thể chứa token tự cấp quyền, không chia sẻ file cấu hình nhạy cảm.
- Metrics CPU/RAM toàn máy, bitrate dựa trên số byte stdout, không phải bitrate đo ở ESP32.
- Chưa có ESP32 firmware, HLS output, cache/sharing stream nhiều client, hỗ trợ DRM, phụ đề, EPG, authentication, đồng bộ audio MJPEG, hardware decode encode, auto reconnect. MP4 browser audio chưa được kiểm chứng với nguồn TV thật.

## 4. API

| Method | Path | Mục đích |
|---|---|---|
| GET | /api/channels | Danh sách kênh |
| POST | /api/channels | Thêm kênh {name, group, kind:"url"/"file", source, description} |
| GET / PUT / DELETE | /api/channels/:id | Chi tiết / cập nhật / xóa |
| POST | /api/channels/:id/validate | Kiểm tra nguồn |
| GET | /api/profiles | Profile |
| POST | /api/sessions | Tạo session {channelId, profile} |
| GET / DELETE | /api/sessions/:id | Trạng thái / dừng |
| GET | /stream/:id/video.mp4 | fMP4 cho browser |
| GET | /stream/:id/video.mjpeg | Multipart MJPEG cho ESP32 |
| GET | /api/system | Metrics |

### Thử MJPEG bằng curl (tạo riêng session)

```bash
curl -X POST http://127.0.0.1:3000/api/sessions \
  -H 'Content-Type: application/json' \
  -d '{"channelId":"demo-motion","profile":"esp32-standard"}'
```
Copy trường `url` từ JSON, ví dụ:
```bash
curl --max-time 5 "http://127.0.0.1:3000/stream/<session-id>/video.mjpeg" -o stream.mjpeg
```
Timeout curl sau 5s là bình thường vì stream liên tục. Tạo lại session sau mỗi lần mở. ESP32 có thể dùng API POST trước khi mở MJPEG; dùng Content-Length trong từng phần multipart để tách JPEG hoặc parser multipart có hỗ trợ boundary minitvframe. Web có nút "Tạo URL cho ESP32" tạo session độc lập.

## 5. Automated tests

```bash
npm test
```
Tests khởi động backend thật trên port ngẫu nhiên, dùng thư mục dữ liệu tạm, kiểm tra CRUD, input validation, streaming thật bằng FFmpeg, ffprobe, độ phân giải, và cleanup process. Không cần truy cập Internet hoặc dùng kênh TV thật.

## 6. Next phase

- Xác nhận nguồn các kênh TV mà người dùng được quyền phát lại.
- Benchmark 15–20 FPS và bitrate trên Ubuntu i3-8100T, 8GB / mạng Wi-Fi thực tế.
- Thêm ESP32 firmware hoặc client test, đồng bộ audio với timestamp riêng, có thể dùng protocol đóng gói A/V thay vì 2 stream độc lập.
- Thêm auth và giới hạn nguồn/host nếu cần remote access; cấu hình tunnel chỉ sau bước này.

### Kết quả kiểm thử tại thời điểm đóng gói

Các test hồi quy v0.3 và v0.4 bao gồm: frontend HTTP/presets, CRUD, FFmpeg MP4/MJPEG, local synthetic HLS, playlist preview/import, parser, loại URL có dấu hiệu DRM, tải text GitHub mô phỏng, snapshot offline và cập nhật URL có xác nhận. Không mở stream truyền hình bên thứ ba để kiểm thử. Frontend đã kiểm tra cú pháp JS và HTTP; chưa xác minh playback trên browser thực tế.
