async function createRenderer(canvas, woodImage) {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw new Error("no-webgpu");
  const device = await adapter.requestDevice();
  device.addEventListener("uncapturederror", (e) => console.error("WebGPU:", e.error.message));
  const context = canvas.getContext("webgpu"), format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: "opaque" });

  const { COMPUTE: C, VERTEX: V, FRAGMENT: F } = GPUShaderStage;
  const B = GPUBufferUsage, T = GPUTextureUsage;
  const buffer = (data, usage) => {
    const b = device.createBuffer({ size: data.byteLength, usage: usage | B.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };
  const texture = (data, fmt, size, bpp = 4) => {
    const t = device.createTexture({ size, format: fmt, dimension: size.length === 3 ? "3d" : "2d", usage: T.TEXTURE_BINDING | T.COPY_DST });
    device.queue.writeTexture({ texture: t }, data, { bytesPerRow: size[0] * bpp, rowsPerImage: size[1] }, size);
    return t;
  };

  const uniforms = new Float32Array(44);
  const uniformBuffer = buffer(uniforms, B.UNIFORM);
  const columns = new Uint32Array(N * N);
  const columnBuffer = buffer(columns, B.STORAGE);
  const shared = [uniformBuffer, columnBuffer].map((b) => ({ buffer: b }));
  const wood = texture(woodImage.data, "rgba8unorm", [woodImage.width, woodImage.height]).createView();

  const base = (vis) => [
    { binding: 0, visibility: vis, buffer: {} },
    { binding: 1, visibility: vis, texture: { viewDimension: "3d" } },
    { binding: 2, visibility: vis, texture: { viewDimension: "3d", sampleType: "uint" } },
    { binding: 3, visibility: vis, buffer: { type: "read-only-storage" } },
    { binding: 7, visibility: vis, texture: { viewDimension: "3d", sampleType: "uint" } },
  ];
  const bind = (layout, list, extra = []) => device.createBindGroup({ layout, entries: list.map((resource, binding) => ({ binding, resource })).concat(extra) });
  const group = (entries) => device.createBindGroupLayout({ entries });

  const lightLayout = group([...base(C),
    { binding: 4, visibility: C, buffer: { type: "read-only-storage" } },
    { binding: 5, visibility: C, buffer: { type: "read-only-storage" } },
    { binding: 6, visibility: C, buffer: { type: "storage" } }]);
  const viewLayout = group([...base(V | F),
    { binding: 4, visibility: F, buffer: { type: "read-only-storage" } },
    { binding: 5, visibility: F, texture: {} }]);
  const depthLayout = group([{ binding: 0, visibility: F, texture: { sampleType: "unfilterable-float" } }]);
  const imageLayout = group([{ binding: 0, visibility: F, texture: {} }, { binding: 1, visibility: F, texture: { sampleType: "unfilterable-float" } }]);

  let world, lightGroup, viewGroup, owned = [];
  function setWorld(next) {
    world = next;
    owned.forEach((r) => r.destroy());
    const vol = texture(world.vol, "rgba8unorm", [N, N, H]), slots = texture(world.index, "r32uint", [N, N, H]);
    const bricks = texture(world.bricks, "r8uint", [N / BRICK, N / BRICK, H / BRICK], 1);
    const skip = [{ binding: 7, resource: bricks.createView() }];
    const faces = buffer(world.faces, B.STORAGE), lights = buffer(world.lights, B.STORAGE);
    const cache = device.createBuffer({ size: world.faces.length * 16, usage: B.STORAGE });
    owned = [vol, slots, bricks, faces, lights, cache];
    const resources = [shared[0], vol.createView(), slots.createView(), shared[1]];
    lightGroup = bind(lightLayout, [...resources, { buffer: faces }, { buffer: lights }, { buffer: cache }], skip);
    viewGroup = bind(viewLayout, [...resources, { buffer: cache }, wood], skip);
    uniforms[25] = world.faces.length; uniforms[26] = world.lights.length;
  }

  const module = (code) => device.createShaderModule({ code });
  const pipelineLayout = (...bindGroupLayouts) => device.createPipelineLayout({ bindGroupLayouts });
  const view = module(viewShader), finish = module(finishShader);
  const blend = { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" }, alpha: {} };
  const [lightPipe, viewPipe, dropPipe, finishPipe] = await Promise.all([
    device.createComputePipelineAsync({ layout: pipelineLayout(lightLayout), compute: { module: module(lightShader) } }),
    device.createRenderPipelineAsync({ layout: pipelineLayout(viewLayout), vertex: { module: view, entryPoint: "vs" },
      fragment: { module: view, entryPoint: "fs", targets: [{ format: "rgba16float" }, { format: "r32float" }] } }),
    device.createRenderPipelineAsync({ layout: pipelineLayout(viewLayout, depthLayout), vertex: { module: view, entryPoint: "dropVs" },
      fragment: { module: view, entryPoint: "dropFs", targets: [{ format: "rgba16float", blend }] }, primitive: { topology: "triangle-strip" } }),
    device.createRenderPipelineAsync({ layout: pipelineLayout(viewLayout, imageLayout), vertex: { module: finish }, fragment: { module: finish, targets: [{ format }] } }),
  ]);

  let targets;
  function resize(w, h) {
    if (targets && canvas.width === w && canvas.height === h) return;
    canvas.width = w; canvas.height = h;
    targets?.textures.forEach((t) => t.destroy());
    const textures = ["rgba16float", "r32float"].map((f) => device.createTexture({ size: [w, h], format: f, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING }));
    const [colour, depth] = textures.map((t) => t.createView());
    targets = { textures, colour, depth, depthGroup: bind(depthLayout, [depth]), imageGroup: bind(imageLayout, [colour, depth]) };
  }

  /** offset(x, y) -> how many voxels the column is still sunk into the ground */
  function setColumns(offset) {
    for (let y = 0, i = 0; y < N; y++) for (let x = 0; x < N; x++, i++) columns[i] = world.top[i] | (offset(i) << 8);
    device.queue.writeBuffer(columnBuffer, 0, columns);
  }

  let frame = 0;
  function gather(enc) {
    uniforms[5] = frame++ % 16777216;
    device.queue.writeBuffer(uniformBuffer, 0, uniforms);
    const light = enc.beginComputePass();
    light.setPipeline(lightPipe);
    light.setBindGroup(0, lightGroup);
    const groups = Math.ceil(world.faces.length / uniforms[42] / 64), across = Math.min(groups, 1024);
    light.dispatchWorkgroups(across, Math.ceil(groups / across));
    light.end();
  }
  /** Fill a fresh light cache before it is first seen. */
  function warmUp(rounds) {
    for (let i = 0; i < rounds; i++) {
      const enc = device.createCommandEncoder();
      gather(enc);
      device.queue.submit([enc.finish()]);
    }
  }

  function draw() {
    const enc = device.createCommandEncoder();
    gather(enc);

    const pass = (pipe, groups, attachments, ...args) => {
      const p = enc.beginRenderPass({ colorAttachments: attachments });
      p.setPipeline(pipe);
      groups.forEach((g, i) => p.setBindGroup(i, g));
      p.draw(...args);
      p.end();
    };
    const fresh = (v) => ({ view: v, loadOp: "clear", storeOp: "store" });
    pass(viewPipe, [viewGroup], [fresh(targets.colour), fresh(targets.depth)], 3);
    pass(dropPipe, [viewGroup, targets.depthGroup], [{ view: targets.colour, loadOp: "load", storeOp: "store" }], 4, 4220);
    pass(finishPipe, [viewGroup, targets.imageGroup], [fresh(context.getCurrentTexture().createView())], 3);
    device.queue.submit([enc.finish()]);
  }
  return { uniforms, resize, setWorld, setColumns, warmUp, draw, lost: device.lost };
}
