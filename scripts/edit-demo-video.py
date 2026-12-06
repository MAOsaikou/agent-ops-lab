"""Programmatic lossless-canvas video editing, Chinese AI voiceover, frosted-charcoal
floating pill captions, and non-intrusive timelapse badge pipeline for AgentOps Harness.

Design principles for the v2 demo video:
- Keep the original 1918x1016 30fps screen recording completely intact (zero crop,
  zero scaling, zero artificial bars, zero dimming or center blocking modals).
- Seamless continuous timeline from 0.0s to 372.8s across 23 narrated segments:
  only smooth per-segment speed adjustment (slow-motion where reading takes longer,
  gentle speed-up on waiting/long transitions), cutting off cleanly at 372.8s
  before the unauthenticated JD link failure tail (372.8s -> 404.37s).
- Warm-charcoal translucent pill subtitles rendered with Pillow (Microsoft YaHei
  Bold) floating 20px above the bottom edge only while speaking, plus a compact
  top-right fast-forward pill during the 2m35s live LLM benchmark wait.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import edge_tts
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
SUBMISSION_DIR = ROOT / "赛题一+三分拙劲破天下+AgentOps Harness-可信多智能体编排与验证平台"
DEFAULT_OUTPUT = SUBMISSION_DIR / "AgentOps-Harness-功能演示视频.mp4"
DEFAULT_BUILD_DIR = Path(
    os.environ.get(
        "AGENTOPS_VIDEO_BUILD_DIR",
        str(Path(tempfile.gettempdir()) / "agentops_demo_video_build_v2"),
    )
)
_ENV_INPUT = os.environ.get("AGENTOPS_VIDEO_INPUT", "").strip()
DEFAULT_INPUT: Path | None = Path(_ENV_INPUT) if _ENV_INPUT else None

FONT_BOLD_PATH = r"C:\Windows\Fonts\msyhbd.ttc"
FONT_REG_PATH = r"C:\Windows\Fonts\msyh.ttc"

OUT_W = 1918
OUT_H = 1016
FPS = 30
CUT_END_SEC = 372.5
MAX_DURATION_SEC = 295.0

VOICE = "zh-CN-XiaoxiaoNeural"
VOICE_RATE = "+15%"

# Palette harmonized with the warm-paper & charcoal product UI
CHARCOAL_PILL_RGBA = (26, 23, 20, 214)
CHARCOAL_BADGE_RGBA = (24, 21, 18, 224)
PILL_BORDER_RGBA = (255, 255, 255, 48)
BADGE_BORDER_RGBA = (242, 198, 102, 200)
GOLD_RGB = (242, 198, 102)
WHITE_RGB = (255, 255, 255)


@dataclass(frozen=True)
class Segment:
    idx: int
    kind: Literal["start_hold", "clip", "fast_wait", "end_clip"]
    src_start: float
    src_end: float
    narration: str
    allow_fast: bool = False


SEGMENTS: list[Segment] = [
    Segment(
        idx=1,
        kind="start_hold",
        src_start=0.0,
        src_end=2.9,
        narration="欢迎体验智能开店参谋平台。它像一支分工明确的 AI 团队，帮卖家算清成本、防亏本、遇断供会砍价。顶部三大功能一目了然：单品上架、开店沙盘与多 AI 同台比拼。",
    ),
    Segment(
        idx=2,
        kind="clip",
        src_start=2.9,
        src_end=6.2,
        narration="点开模型配置，系统已接通真实 DeepSeek 大模型。但所有算账和风控都由本地严格校验，绝不乱编数字。",
    ),
    Segment(
        idx=3,
        kind="clip",
        src_start=6.2,
        src_end=8.3,
        narration="用起来很简单，贴链接或手填进货价和运费就行。先选拼多多纯棉短袖，点击开始评审。",
    ),
    Segment(
        idx=4,
        kind="clip",
        src_start=8.3,
        src_end=29.8,
        narration="十个不同分工的 AI 立刻接力干活，算成本、看同行、管推广加风控挑刺，每步进度全程透明。",
        allow_fast=True,
    ),
    Segment(
        idx=5,
        kind="clip",
        src_start=29.8,
        src_end=41.2,
        narration="算完不会擅自做主，而是停下等你拍板。保本价二十七块四毛七，建议卖四十块九，最差行情三十天保底赚一万四，同时坦诚提醒有六天会缺货。下方三套方案并排对比。",
    ),
    Segment(
        idx=6,
        kind="clip",
        src_start=41.2,
        src_end=51.8,
        narration="看亮点模型协作会审：采购定价建议稳价，运营想低价冲量，主持人立刻追问现金流风险。运营接受质询改投稳价达成共识，且模型绝不能改动风控红线。",
    ),
    Segment(
        idx=7,
        kind="clip",
        src_start=51.8,
        src_end=63.5,
        narration="往下翻，算账底稿和风控依据有据可查，还顺手写好了合规标题卖点并标出核对项，一键复制上架。",
    ),
    Segment(
        idx=8,
        kind="clip",
        src_start=63.5,
        src_end=67.5,
        narration="再看京东护颈枕案例，我们故意填了每天五百元超高广告费，看 AI 会不会盲目烧钱。",
    ),
    Segment(
        idx=9,
        kind="clip",
        src_start=67.5,
        src_end=87.8,
        narration="风控官马上发现广告太烧钱，打回去自动压低预算重算，连改两轮直接帮卖家省下冤枉钱。",
        allow_fast=True,
    ),
    Segment(
        idx=10,
        kind="clip",
        src_start=87.8,
        src_end=94.5,
        narration="改完出炉：保本三十块八毛二，推荐卖八十九块九，毛利超五成，最差行情三十天保底赚四万三，点绿色按钮拍板封存。",
    ),
    Segment(
        idx=11,
        kind="clip",
        src_start=94.5,
        src_end=99.8,
        narration="右侧历史随时回看：除了已拍板和待拍板记录，严重亏本会直接驳回，缺同行价则诚实追问补齐，绝不瞎编。",
    ),
    Segment(
        idx=12,
        kind="clip",
        src_start=99.8,
        src_end=105.0,
        narration="点右下角按钮，就能把这件商品一键带入八回合模拟开店沙盘提前演练。",
    ),
    Segment(
        idx=13,
        kind="clip",
        src_start=105.0,
        src_end=112.0,
        narration="沙盘专测三大突发状况：春季大促、主供断供和同行价格战。选中主供断供一键开跑。",
    ),
    Segment(
        idx=14,
        kind="clip",
        src_start=112.0,
        src_end=126.5,
        narration="八回合瞬间跑完，断供依然净赚六百四十一元。第一回合复盘后，定价助手还自动升级了策略，真正吃一堑长一智。",
    ),
    Segment(
        idx=15,
        kind="clip",
        src_start=126.5,
        src_end=134.5,
        narration="看谈判表：主力厂家没货时，AI 找备用厂家连砍三轮成交四笔，且每句砍价话术都严格把关绝不泄密底价。下方资金利润曲线一目了然。",
    ),
    Segment(
        idx=16,
        kind="clip",
        src_start=134.5,
        src_end=146.5,
        narration="底部是防篡改电子账本，每回合盖上环环相扣的防伪封条，点尝试篡改直接锁定拦截，账目真实可信。",
    ),
    Segment(
        idx=17,
        kind="clip",
        src_start=146.5,
        src_end=163.5,
        narration="切春季大促再测，八回合稳赚五百七十元，风控全过并自动升级策略，各种行情都稳得住。",
        allow_fast=True,
    ),
    Segment(
        idx=18,
        kind="clip",
        src_start=163.5,
        src_end=173.5,
        narration="最后进入同台比武：到底多 AI 团队强，还是单个 AI 单干就行？点按钮同卷考测四种模式。",
    ),
    Segment(
        idx=19,
        kind="fast_wait",
        src_start=173.5,
        src_end=328.5,
        narration="后台正实时连大模型跑完十二道选品题和三场开店实战，实测两分半。这里快进跳过等待，直接看真实成绩！",
        allow_fast=True,
    ),
    Segment(
        idx=20,
        kind="clip",
        src_start=328.5,
        src_end=347.0,
        narration="成绩出炉！十二道带坑选品题：死公式和单 AI 都只对七道不到六成，无审多 AI 对十道，我们完整多 AI 团队拿下十二道百分百满分，零误判！",
    ),
    Segment(
        idx=21,
        kind="clip",
        src_start=347.0,
        src_end=361.5,
        narration="看逐题对比：单 AI 容易被高销量忽悠选错，多 AI 靠互相挑刺把亏本和高退货坑全拦下，超时也能自动兜底。",
    ),
    Segment(
        idx=22,
        kind="clip",
        src_start=361.5,
        src_end=365.3,
        narration="再看八回合开店总账单：死公式亏八百八十九元，单 AI 赚一千三百五十四元，我们完整多 AI 狂赚一千七百九十三元夺冠，比单 AI 多赚超三成！断供和价格战双双第一，风控百分百通过。",
    ),
    Segment(
        idx=23,
        kind="end_clip",
        src_start=365.3,
        src_end=372.5,
        narration="切回首页，所有拍板方案都封存在历史里随时回放。算得准、省广告、会砍价、防篡改，让普通卖家轻松拥有靠谱的 AI 参谋团队。感谢观看！",
    ),
]


def validate_timeline(segments: list[Segment]) -> None:
    if not segments:
        raise ValueError("SEGMENTS cannot be empty.")
    if abs(segments[0].src_start - 0.0) > 1e-6:
        raise ValueError(f"First segment must start at 0.0s, got {segments[0].src_start}")
    if abs(segments[-1].src_end - CUT_END_SEC) > 1e-6:
        raise ValueError(f"Last segment must end at {CUT_END_SEC}s, got {segments[-1].src_end}")
    for i in range(len(segments) - 1):
        cur, nxt = segments[i], segments[i + 1]
        if cur.src_end <= cur.src_start:
            raise ValueError(f"Invalid range on seg {cur.idx}: {cur.src_start}->{cur.src_end}")
        if abs(cur.src_end - nxt.src_start) > 1e-6:
            raise ValueError(
                f"Timeline gap/overlap between seg {cur.idx} ({cur.src_end}) and seg {nxt.idx} ({nxt.src_start})"
            )


def load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(FONT_BOLD_PATH if bold else FONT_REG_PATH, size)


def run_cmd(cmd: list[str], cwd: Path | None = None) -> str:
    proc = subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"Command failed ({proc.returncode}): {' '.join(cmd)}\n"
            f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
        )
    return proc.stdout


def probe_video_info(path: Path) -> dict:
    out = run_cmd(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration,size:stream=codec_type,codec_name,width,height",
            "-of",
            "json",
            str(path),
        ]
    )
    return json.loads(out)


def probe_duration(path: Path) -> float:
    return float(probe_video_info(path)["format"]["duration"])


def get_proxy_url() -> str | None:
    return (
        os.environ.get("HTTPS_PROXY")
        or os.environ.get("https_proxy")
        or os.environ.get("HTTP_PROXY")
        or os.environ.get("http_proxy")
    )


async def synth_one_tts(
    seg: Segment,
    mp3_path: Path,
    voice_rate: str,
    force: bool,
    sem: asyncio.Semaphore,
) -> None:
    sig_path = mp3_path.with_suffix(".txt")
    sig_content = f"{VOICE}|{voice_rate}|{seg.narration}"
    if (
        not force
        and mp3_path.exists()
        and mp3_path.stat().st_size > 2048
        and sig_path.exists()
        and sig_path.read_text(encoding="utf-8") == sig_content
    ):
        return
    proxy = get_proxy_url()
    last_err: Exception | None = None
    async with sem:
        for attempt in range(1, 6):
            try:
                tmp_path = mp3_path.with_suffix(".tmp.mp3")
                comm = edge_tts.Communicate(
                    seg.narration,
                    VOICE,
                    rate=voice_rate,
                    proxy=proxy,
                )
                await comm.save(str(tmp_path))
                if tmp_path.exists() and tmp_path.stat().st_size > 2048:
                    tmp_path.replace(mp3_path)
                    sig_path.write_text(sig_content, encoding="utf-8")
                    return
                raise RuntimeError("Empty TTS output")
            except Exception as err:  # noqa: BLE001
                last_err = err
                await asyncio.sleep(0.8 * attempt)
    raise RuntimeError(f"TTS failed for segment {seg.idx:02d}: {last_err}")


async def synth_all_tts(
    audio_dir: Path,
    voice_rate: str,
    force: bool,
) -> dict[int, tuple[Path, float]]:
    sem = asyncio.Semaphore(4)
    tasks = [
        synth_one_tts(seg, audio_dir / f"seg_{seg.idx:02d}.mp3", voice_rate, force, sem)
        for seg in SEGMENTS
    ]
    await asyncio.gather(*tasks)
    return {
        seg.idx: (
            audio_dir / f"seg_{seg.idx:02d}.mp3",
            probe_duration(audio_dir / f"seg_{seg.idx:02d}.mp3"),
        )
        for seg in SEGMENTS
    }


def split_subtitle_lines(text: str, max_chars: int = 24) -> list[str]:
    """Split Chinese narration into crisp single-line chunks <= max_chars."""
    raw_clauses = [c.strip() for c in re.split(r"(?<=[。！？；：，])", text) if c.strip()]
    merged: list[str] = []
    buf = ""
    for clause in raw_clauses:
        clean = clause.strip()
        if not clean:
            continue
        if len(buf) + len(clean) <= max_chars:
            buf += clean
        else:
            if buf:
                merged.append(buf.rstrip("，。；："))
            if len(clean) <= max_chars:
                buf = clean
            else:
                tokens = re.findall(r"[A-Za-z0-9.\-%]+|.", clean)
                cur = ""
                for tok in tokens:
                    if len(cur) + len(tok) > max_chars and cur:
                        merged.append(cur.strip().rstrip("，。；："))
                        cur = tok
                    else:
                        cur += tok
                buf = cur.strip()
    if buf:
        merged.append(buf.rstrip("，。；："))
    return merged


def build_segment_captions(
    seg: Segment,
    exact_dur: float,
    audio_dur: float,
    cap_dir: Path,
) -> list[tuple[Path, float, float]]:
    """Create floating translucent charcoal pill PNGs and local [start, end] times."""
    delay = 0.25 if seg.kind in ("start_hold", "end_clip") else 0.12
    speech_start = delay
    speech_end = min(exact_dur - 0.05, speech_start + audio_dur)
    chunks = split_subtitle_lines(seg.narration, max_chars=24)
    weights = [max(1, len(c)) for c in chunks]
    total_w = sum(weights)
    span = max(0.5, speech_end - speech_start)

    font = load_font(27, bold=True)
    probe_im = Image.new("RGBA", (10, 10))
    pdraw = ImageDraw.Draw(probe_im)

    items: list[tuple[Path, float, float]] = []
    cur = speech_start
    for idx, (chunk, w) in enumerate(zip(chunks, weights)):
        dur = span * (w / total_w)
        nxt = speech_end if idx == len(chunks) - 1 else cur + dur

        tb = pdraw.textbbox((0, 0), chunk, font=font)
        tw = tb[2] - tb[0]
        th = tb[3] - tb[1]
        pw = tw + 52
        if pw % 2 == 1:
            pw += 1
        ph = 52

        pill = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
        draw = ImageDraw.Draw(pill)
        draw.rounded_rectangle(
            [0, 0, pw - 1, ph - 1],
            radius=14,
            fill=CHARCOAL_PILL_RGBA,
            outline=PILL_BORDER_RGBA,
            width=1,
        )
        tx = (pw - tw) // 2 - tb[0]
        ty = (ph - th) // 2 - tb[1] - 1
        draw.text((tx + 1, ty + 1), chunk, font=font, fill=(0, 0, 0, 135))
        draw.text((tx, ty), chunk, font=font, fill=WHITE_RGB + (255,))

        png_path = cap_dir / f"seg_{seg.idx:02d}_cap_{idx:02d}.png"
        pill.save(png_path)
        items.append((png_path, cur, nxt))
        cur = nxt
    return items


def build_fast_forward_badge(badge_path: Path, speed_ratio: float, real_secs: float) -> Path:
    """Create a compact translucent top-right pill badge without dimming or blocking UI."""
    speed_label = max(2, round(speed_ratio))
    mm, ss = divmod(int(round(real_secs)), 60)
    text = f"真实大模型跑分中 · 约 {speed_label}x 快进（实测 {mm} 分 {ss:02d} 秒）"
    font = load_font(20, bold=True)
    probe = Image.new("RGBA", (10, 10))
    pdraw = ImageDraw.Draw(probe)
    tb = pdraw.textbbox((0, 0), text, font=font)
    tw = tb[2] - tb[0]
    th = tb[3] - tb[1]

    icon_space = 26
    pw = tw + icon_space + 44
    if pw % 2 == 1:
        pw += 1
    ph = 44

    badge = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
    draw = ImageDraw.Draw(badge)
    draw.rounded_rectangle(
        [0, 0, pw - 1, ph - 1],
        radius=22,
        fill=CHARCOAL_BADGE_RGBA,
        outline=BADGE_BORDER_RGBA,
        width=2,
    )
    # Draw crisp vector double-arrow fast-forward icon in gold (no missing emoji glyphs)
    cy = ph // 2
    draw.polygon([(18, cy - 6), (27, cy), (18, cy + 6)], fill=GOLD_RGB + (255,))
    draw.polygon([(27, cy - 6), (36, cy), (27, cy + 6)], fill=GOLD_RGB + (255,))

    tx = 46 - tb[0]
    ty = (ph - th) // 2 - tb[1] - 1
    draw.text((tx, ty), text, font=font, fill=WHITE_RGB + (255,))
    badge.save(badge_path)
    return badge_path


def compute_segment_target_dur(seg: Segment, audio_dur: float) -> float:
    if seg.kind == "start_hold":
        return audio_dur + 0.50
    if seg.kind == "end_clip":
        return audio_dur + 1.00
    if seg.kind == "fast_wait":
        return audio_dur + 0.35
    return audio_dur + 0.30


def render_segment_clip(
    seg: Segment,
    input_mp4: Path,
    audio_mp3: Path,
    captions: list[tuple[Path, float, float]],
    exact_dur: float,
    out_mkv: Path,
    badge_path: Path | None = None,
) -> None:
    """Render one segment with pure speed adjustment (plus subtle start/end hold & fade)."""
    src_dur = seg.src_end - seg.src_start

    if seg.kind == "start_hold":
        # Gently slow down 0->2.9s to ~0.85x after holding on the crisp opening frame
        motion_dur = src_dur / 0.85
        if exact_dur > motion_dur + 0.25:
            hold_dur = exact_dur - motion_dur
            retime_chain = (
                f"setpts={1.0 / 0.85:.6f}*PTS,"
                f"tpad=start_mode=clone:start_duration={hold_dur:.6f},"
                f"fade=t=in:st=0:d=0.40"
            )
        else:
            retime_chain = f"setpts={exact_dur / src_dur:.6f}*PTS,fade=t=in:st=0:d=0.40"
        delay_ms = 250
    elif seg.kind == "end_clip":
        # Play 365.3->372.8 at ~0.95x, hold cleanly on Tab 1 saved-history frame, fade out
        slow_factor = 1.0 / 0.95
        motion_dur = src_dur * slow_factor
        hold_dur = max(0.0, exact_dur - motion_dur)
        fade_st = max(0.5, exact_dur - 0.80)
        if hold_dur > 0.04:
            retime_chain = (
                f"setpts={slow_factor:.6f}*PTS,"
                f"tpad=stop_mode=clone:stop_duration={hold_dur:.6f},"
                f"fade=t=out:st={fade_st:.3f}:d=0.80"
            )
        else:
            retime_chain = (
                f"setpts={exact_dur / src_dur:.6f}*PTS,"
                f"fade=t=out:st={fade_st:.3f}:d=0.80"
            )
        delay_ms = 250
    else:
        # Pure continuous speed adjustment for both clip & fast_wait segments
        pts_factor = exact_dur / src_dur
        retime_chain = f"setpts={pts_factor:.6f}*PTS"
        delay_ms = 120

    # Pre-seek 1.5s earlier + accurate filter trim for frame-exact cut alignment across long spans
    pre_margin = min(1.5, seg.src_start)
    seek_start = seg.src_start - pre_margin

    cmd: list[str] = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{seek_start:.3f}",
        "-t",
        f"{src_dur + pre_margin + 0.5:.3f}",
        "-i",
        str(input_mp4),
        "-i",
        str(audio_mp3),
    ]

    overlay_inputs: list[tuple[Path, str]] = []
    if badge_path is not None:
        overlay_inputs.append((badge_path, "x=W-w-28:y=114"))
    for cap_png, s, e in captions:
        overlay_inputs.append((cap_png, f"x=(W-w)/2:y=H-h-20:enable='between(t,{s:.3f},{e:.3f})'"))

    for img_path, _ in overlay_inputs:
        cmd.extend(["-loop", "1", "-t", f"{exact_dur:.6f}", "-i", str(img_path)])

    filters: list[str] = [
        f"[0:v]trim=start={pre_margin:.6f}:duration={src_dur:.6f},setpts=PTS-STARTPTS,"
        f"{retime_chain},fps={FPS},trim=duration={exact_dur:.6f},setpts=PTS-STARTPTS[v0]"
    ]

    cur_label = "v0"
    for i, (_, overlay_expr) in enumerate(overlay_inputs):
        in_idx = i + 2
        nxt_label = f"v{i + 1}"
        filters.append(f"[{cur_label}][{in_idx}:v]overlay={overlay_expr}[{nxt_label}]")
        cur_label = nxt_label

    filters.append(f"[{cur_label}]format=yuv420p[vout]")
    filters.append(
        f"[1:a]adelay={delay_ms}|{delay_ms},apad,atrim=0:{exact_dur:.6f},asetpts=PTS-STARTPTS[aout]"
    )

    cmd.extend(
        [
            "-filter_complex",
            ";".join(filters),
            "-map",
            "[vout]",
            "-map",
            "[aout]",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "17",
            "-pix_fmt",
            "yuv420p",
            "-r",
            str(FPS),
            "-c:a",
            "pcm_s16le",
            "-ar",
            "48000",
            "-ac",
            "2",
            str(out_mkv),
        ]
    )
    run_cmd(cmd)


def fmt_srt_time(sec: float) -> str:
    ms = max(0, int(round(sec * 1000)))
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, ms_rem = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms_rem:03d}"


def write_srt(global_captions: list[tuple[str, float, float]], srt_path: Path) -> None:
    lines: list[str] = []
    for idx, (text, s, e) in enumerate(global_captions, start=1):
        lines.append(f"{idx}\n{fmt_srt_time(s)} --> {fmt_srt_time(e)}\n{text}\n")
    srt_path.write_text("\n".join(lines), encoding="utf-8")


def main() -> None:
    validate_timeline(SEGMENTS)

    parser = argparse.ArgumentParser(
        description="Edit AgentOps-Harness demo video with speed retiming, AI voiceover, and pill captions."
    )
    parser.add_argument(
        "--input",
        type=Path,
        default=DEFAULT_INPUT,
        help="原始录屏视频路径（也可通过环境变量 AGENTOPS_VIDEO_INPUT 指定）",
    )
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--build-dir", type=Path, default=DEFAULT_BUILD_DIR)
    parser.add_argument("--voice-rate", type=str, default=VOICE_RATE)
    parser.add_argument("--force-tts", action="store_true")
    args = parser.parse_args()

    input_path: Path | None = args.input
    if input_path is None:
        raise FileNotFoundError(
            "未指定输入原始录屏视频路径。请通过 --input <源录屏.mp4> 参数，"
            "或设置环境变量 AGENTOPS_VIDEO_INPUT 指定原始 1918x1016 录屏文件路径。"
        )
    if not input_path.exists():
        raise FileNotFoundError(
            f"找不到输入视频文件：{input_path}。请检查路径，或通过 --input / 环境变量 AGENTOPS_VIDEO_INPUT 重新指定。"
        )

    build_dir: Path = args.build_dir
    audio_dir = build_dir / "audio"
    cap_dir = build_dir / "captions"
    clips_dir = build_dir / "clips"
    for d in (build_dir, audio_dir, cap_dir, clips_dir):
        d.mkdir(parents=True, exist_ok=True)

    output_path = args.output
    backup_path = build_dir / "raw_source_backup.mp4"

    # Prevent in-place read/write truncation by backing up first
    if input_path.resolve() == output_path.resolve():
        if not backup_path.exists():
            print(f"[0/4] Backing up source video to {backup_path}...")
            shutil.copy2(input_path, backup_path)
        input_path = backup_path

    src_info = probe_video_info(input_path)
    src_duration = float(src_info["format"]["duration"])
    if src_duration < CUT_END_SEC:
        raise RuntimeError(
            f"Input video duration ({src_duration:.2f}s) is shorter than CUT_END_SEC ({CUT_END_SEC}s)."
        )

    print(f"[1/4] Synthesizing Chinese AI voiceover ({VOICE}, rate={args.voice_rate}) for {len(SEGMENTS)} segments...")
    audio_map = asyncio.run(synth_all_tts(audio_dir, voice_rate=args.voice_rate, force=args.force_tts))

    planned_durations: dict[int, tuple[int, float]] = {}
    total_planned_dur = 0.0
    for seg in SEGMENTS:
        _, audio_dur = audio_map[seg.idx]
        target_dur = compute_segment_target_dur(seg, audio_dur)
        n_frames = max(1, round(target_dur * FPS))
        exact_dur = n_frames / FPS
        planned_durations[seg.idx] = (n_frames, exact_dur)
        total_planned_dur += exact_dur

    print(f"      Planned total duration: {total_planned_dur:.2f}s ({total_planned_dur / 60:.2f} min)")
    if total_planned_dur >= MAX_DURATION_SEC:
        raise RuntimeError(
            f"Planned duration {total_planned_dur:.2f}s exceeds limit ({MAX_DURATION_SEC:.2f}s). "
            f"Increase --voice-rate (e.g. +15%) or shorten narrations."
        )

    print(f"[2/4] Rendering {OUT_W}x{OUT_H} segments with continuous speed adjustment & pill captions...")
    clip_paths: list[Path] = []
    global_captions: list[tuple[str, float, float]] = []
    global_cursor = 0.0

    for seg in SEGMENTS:
        mp3_path, audio_dur = audio_map[seg.idx]
        _, exact_dur = planned_durations[seg.idx]
        src_dur = seg.src_end - seg.src_start
        speed_ratio = src_dur / exact_dur

        captions = build_segment_captions(seg, exact_dur, audio_dur, cap_dir)
        chunks = split_subtitle_lines(seg.narration, max_chars=24)
        for text, (_, ls, le) in zip(chunks, captions):
            global_captions.append((text, global_cursor + ls, global_cursor + le))

        badge_path: Path | None = None
        if seg.kind == "fast_wait":
            badge_path = build_fast_forward_badge(
                cap_dir / f"seg_{seg.idx:02d}_badge.png",
                speed_ratio=speed_ratio,
                real_secs=src_dur,
            )

        out_mkv = clips_dir / f"clip_{seg.idx:02d}.mkv"
        clip_paths.append(out_mkv)

        print(
            f"  - Seg {seg.idx:02d} [{seg.kind:10s}] src={seg.src_start:5.1f}-{seg.src_end:5.1f}s "
            f"({src_dur:5.1f}s) -> exact={exact_dur:5.2f}s ({speed_ratio:5.2f}x, {len(captions)} pills)"
        )

        render_segment_clip(
            seg=seg,
            input_mp4=input_path,
            audio_mp3=mp3_path,
            captions=captions,
            exact_dur=exact_dur,
            out_mkv=out_mkv,
            badge_path=badge_path,
        )
        global_cursor += exact_dur

    write_srt(global_captions, build_dir / "subtitles.srt")

    print(f"[3/4] Concatenating {len(clip_paths)} lossless MKV segments (total {global_cursor:.2f}s)...")
    concat_txt = build_dir / "concat.txt"
    concat_txt.write_text(
        "\n".join(f"file '{p.as_posix()}'" for p in clip_paths) + "\n",
        encoding="utf-8",
    )
    merged_mkv = build_dir / "merged.mkv"
    run_cmd(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(concat_txt),
            "-c",
            "copy",
            str(merged_mkv),
        ]
    )

    print("[4/4] Final encode with broadcast loudness normalization (-16 LUFS)...")
    staged_final = build_dir / "final_output.mp4"
    run_cmd(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(merged_mkv),
            "-af",
            "loudnorm=I=-16:TP=-1.5:LRA=11",
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-ar",
            "48000",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            str(staged_final),
        ]
    )

    out_info = probe_video_info(staged_final)
    final_dur = float(out_info["format"]["duration"])
    v_streams = [s for s in out_info["streams"] if s["codec_type"] == "video"]
    a_streams = [s for s in out_info["streams"] if s["codec_type"] == "audio"]
    if not v_streams or not a_streams:
        raise RuntimeError("Rendered output is missing video or audio stream.")
    if v_streams[0]["width"] != OUT_W or v_streams[0]["height"] != OUT_H:
        raise RuntimeError(
            f"Unexpected output resolution: {v_streams[0]['width']}x{v_streams[0]['height']}"
        )
    if final_dur >= 298.0:
        raise RuntimeError(f"Final duration {final_dur:.2f}s exceeds 5-minute limit.")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_target = output_path.with_suffix(".tmp.mp4")
    shutil.copy2(staged_final, tmp_target)
    os.replace(tmp_target, output_path)

    size_mb = output_path.stat().st_size / (1024 * 1024)
    print(f"DONE! Output: {output_path} ({final_dur:.2f}s, {size_mb:.1f} MB)")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
