# 창가의 상자

지금 시각과 날씨, 계절이 한옥 마당에 그대로 나타나는 상자 속 디오라마.

`index.html`을 더블클릭하면 된다. WebGPU를 지원하는 브라우저(최신 Chrome, Edge 등)가 필요하고, 설치할 것은 없다.
`node serve.mjs`로 http://localhost:5173 에 띄울 수도 있다.

## 구조

| 파일 | 역할 |
|---|---|
| `src/world.js` | 슬라이스 PNG를 배치해 384×384×160 복셀 세계를 만든다. 소품 배치와 계절별 모습은 `LAYOUT` |
| `src/sky.js` | 해·달 위치, 하늘색, Open-Meteo 날씨 |
| `src/shaders.js` | 복셀 레이트레이싱, 복셀 면 단위 간접광 캐시, 비·눈·구름, 마감 |
| `src/renderer.js`, `src/main.js` | WebGPU 설정 / 화면과 조작 |
| `assets/` | [sprite-stacking](https://github.com/danielwh2/sprite-stacking) 형식의 슬라이스 PNG (왼쪽이 바닥), 크기는 `manifest.json`. 앱은 이를 묶은 `src/assets.js`를 읽는다 |

좌표는 소수 둘째 자리(약 1km)로 반올림해 Open-Meteo에 보낸다. 다른 서버로 보내는 정보는 없다.

## 소품 추가

이미지 서버의 `~/image_gen/box-diorama`에 `tools/`를 복사해 실행한다.
그림(FLUX.2 klein 4B) → 3D(TRELLIS.2) → 슬라이스 순서다.

```bash
# tools/props.json에 prompt, seed, size(복셀), axis 추가 후
# "from": "kaki"처럼 쓰면 기존 그림을 편집해 계절 변형을 만든다
systemctl --user start comfyui@0
python3 gen.py image NAME       # out/klein/NAME.png 확인, 마음에 안 들면 seed 변경
python3 gen.py mesh NAME
bash build.sh                   # out/strips/ -> 프로젝트 assets/로 복사
systemctl --user stop comfyui@0
```

`python tools/preview.py out.png assets/NAME.png:높이`로 여러 각도를 확인하고 `src/world.js`의 `LAYOUT`에 넣는다.
`assets/`를 바꾼 뒤에는 `node tools/pack.mjs`로 다시 묶는다.
바닥 텍스처는 `python tools/textures.py 원본폴더 assets`로 만든다.

## 라이선스

[MIT](LICENSE). 날씨 자료는 [Open-Meteo](https://open-meteo.com/)(CC BY 4.0)에서 받아 온다.
