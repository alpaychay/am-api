const { spawn } = require("child_process");

function run(cmd, args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let out = "";
    let err = "";
    const t = setTimeout(() => {
      p.kill("SIGKILL");
      reject(new Error(cmd + " timeout"));
    }, timeoutMs);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => {
      err += d;
      if (err.length > 20000) err = err.slice(-20000);
    });
    p.on("error", (e) => {
      clearTimeout(t);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(t);
      if (code === 0) resolve(out);
      else reject(new Error(err.split("\n").filter(Boolean).slice(-4).join(" | ") || cmd + " exit " + code));
    });
  });
}

async function probe(file) {
  const out = await run("ffprobe", [
    "-v", "error",
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height:format=duration",
    "-of", "json",
    file,
  ]);
  const j = JSON.parse(out);
  if (!j.streams || !j.streams[0]) throw new Error("File bukan video yang valid");
  return {
    width: j.streams[0].width,
    height: j.streams[0].height,
    duration: Number(j.format.duration) || 0,
  };
}

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// slots: [{x,y,w,h,start?,end?}] dengan x,y,w,h berupa pecahan 0..1 dari ukuran video
function buildArgs(videoPath, info, slots, photoPaths, outPath) {
  const args = ["-y", "-i", videoPath];
  for (const p of photoPaths) args.push("-loop", "1", "-framerate", "30", "-i", p);

  const filters = [];
  let last = "[0:v]";
  slots.forEach((s, i) => {
    const W = even(s.w * info.width);
    const H = even(s.h * info.height);
    const X = Math.round(s.x * info.width);
    const Y = Math.round(s.y * info.height);
    const start = s.start != null ? s.start : 0;
    const end = s.end != null ? s.end : info.duration + 1;
    filters.push(
      `[${i + 1}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,format=yuv420p[p${i}]`
    );
    filters.push(`${last}[p${i}]overlay=${X}:${Y}:enable='between(t,${start},${end})':shortest=1[v${i}]`);
    last = `[v${i}]`;
  });

  args.push(
    "-filter_complex", filters.join(";"),
    "-map", last,
    "-map", "0:a?",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
    "-c:a", "copy",
    "-movflags", "+faststart",
    outPath
  );
  return args;
}

async function renderVideo(videoPath, info, slots, photoPaths, outPath) {
  await run("ffmpeg", buildArgs(videoPath, info, slots, photoPaths, outPath));
}

module.exports = { run, probe, buildArgs, renderVideo };
