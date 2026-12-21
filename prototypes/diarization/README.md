# Прототип разметки спикеров (этап 7.0)

Сравнение **sherpa-onnx** (CPU, без torch) и **pyannote** community-1 (GPU) на одних записях:
VoxConverse dev (английский, настоящие разговоры, на нём подбираются пороги) и синтетические
русские диалоги из mTEDx ru (основная оценка, версии «чистая» и «звонок»). Отдельный uv-проект:
зависимости шлюза не меняются. Данные, модели и результаты — в `work/` (не в git).

## Mac: разработка и дымовой прогон

```bash
uv sync                                    # без torch и pyannote
uv run pytest
uv run python -m diar.fetch models         # модели sherpa-onnx, ~150 МБ
uv run python -m diar.smoke                # 2 диалога из голосов macOS (say)
uv run python -m diar.run_sherpa --dataset work/data/smoke --embedding titanet --mode oracle
uv run python -m diar.evaluate --tune-on smoke --targets smoke   # → work/report.md
```

## Windows: замеры

Каталог `D:\Developer\my_projects\diarization-prototype\`: `code\` (копия этого каталога),
`work\` (данные, модели, прогоны), `cache\hf\` (веса Hugging Face), `.env` (`HF_TOKEN=…`,
создаёт пользователь; нужен только для pyannote). Запуск — с Mac по SSH (`aigw-win`):

```bash
scripts/win-sync.sh                        # код → Windows, сборка образа diar-proto
scripts/win-run.sh python -m diar.fetch models
scripts/win-run.sh python -m diar.fetch voxconverse
scripts/win-run.sh python -m diar.fetch mtedx            # ru-en; мало дикторов → --variant ru
scripts/win-run.sh python -m diar.build_ru --mtedx work/raw/mtedx --out work/data

# 1) пороги на VoxConverse, 2) русские наборы с выбранным порогом и oracle, 3) pyannote
scripts/win-run.sh python -m diar.run_sherpa --dataset work/data/voxconverse \
    --embedding titanet --mode auto --threshold 0.3 0.4 0.5 0.6 0.7 0.8 0.9
scripts/win-run.sh python -m diar.evaluate               # → work/runs/thresholds.json
scripts/win-run.sh python -m diar.run_pyannote --dataset work/data/ru-clean --mode auto
scripts/win-run.sh python -m diar.evaluate               # → work/report.md
```

Docker из SSH-сессии не видит хранилище учётных данных Windows, поэтому `win-docker.sh`
использует отдельный конфиг `%USERPROFILE%\.docker-ssh`. Прогон, прерванный посередине,
продолжается повторным запуском (готовые файлы пропускаются).
