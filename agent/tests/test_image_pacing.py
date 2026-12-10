import asyncio

from flowboard.worker import processor


def test_image_sends_spaced_30_to_60s(monkeypatch):
    monkeypatch.setattr(processor, "IMAGE_GAP_RANGE", (30.0, 60.0))
    clock = {"t": 1000.0}
    waits: list[float] = []

    async def fake_sleep(s):
        waits.append(s)
        clock["t"] += s

    monkeypatch.setattr(processor.time, "monotonic", lambda: clock["t"])
    monkeypatch.setattr(processor.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(processor, "_pace_key", lambda: "acc1")

    async def run():
        await processor._pace_image_send("gen_image")   # first: no wait
        clock["t"] += 5                                  # next job 5 s later
        await processor._pace_image_send("gen_image")
        clock["t"] += 100                                # long idle: no wait
        await processor._pace_image_send("edit_image")

    asyncio.run(run())
    assert len(waits) == 1 and 25.0 <= waits[0] <= 55.0


def test_other_account_not_delayed(monkeypatch):
    monkeypatch.setattr(processor, "IMAGE_GAP_RANGE", (30.0, 60.0))
    waits: list[float] = []

    async def fake_sleep(s):
        waits.append(s)

    monkeypatch.setattr(processor.asyncio, "sleep", fake_sleep)
    keys = iter(["a", "b"])
    monkeypatch.setattr(processor, "_pace_key", lambda: next(keys))

    async def run():
        await processor._pace_image_send("gen_image")
        await processor._pace_image_send("gen_image")

    asyncio.run(run())
    assert waits == []
