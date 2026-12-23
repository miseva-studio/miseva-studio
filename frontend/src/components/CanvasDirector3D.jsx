import React, { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js'

export const D3_ENV_PRESETS = {
  studio: { label: '影棚', bg: '#171717', ground: '#242424', key: '#ffffff', keyI: 3.4, keyAz: -34, keyEl: 51, fill: '#ffffff', fillI: 2.1, rim: '#ffffff', rimI: 1.1 },
  day: { label: '日景', bg: '#9cc5ef', ground: '#6c8a5a', key: '#fff3dd', keyI: 4.2, keyAz: 40, keyEl: 62, fill: '#dbe9ff', fillI: 1.6, rim: '#ffffff', rimI: 0.8 },
  night: { label: '夜景', bg: '#060913', ground: '#0e1322', key: '#9db8ff', keyI: 2.6, keyAz: -48, keyEl: 38, fill: '#3d4a7a', fillI: 1.2, rim: '#ff9d5c', rimI: 2.0 },
  black: { label: '纯黑', bg: '#000000', ground: '#0b0b0b', key: '#ffffff', keyI: 3.0, keyAz: -30, keyEl: 50, fill: '#ffffff', fillI: 1.2, rim: '#ffffff', rimI: 0.8 },
}

export function defaultD3Scene() {
  const p = D3_ENV_PRESETS.studio
  return {
    env: 'studio', bg: p.bg, ground: p.ground, showGround: true, groundOpacity: 50, exposure: 1.05, showGrid: true,
    key: { color: p.key, intensity: p.keyI, az: p.keyAz, el: p.keyEl, castShadow: true },
    fill: { color: p.fill, intensity: p.fillI },
    rim: { color: p.rim, intensity: p.rimI },
    cameras: [{ id: 'c1', name: '机位 1', pos: [5.2, 2.6, 6.2], target: [0, 1.1, 0], fov: 35 }],
    objects: [],
    activeCam: 'c1',
  }
}

const PROP_MODELS = [
  ['box', '立方体'], ['sphere', '球体'], ['pillar', '圆柱'],
  ['tree', '树'], ['rock', '岩石'],
  ['table', '桌子'], ['chair', '椅子'], ['sofa', '沙发'], ['bed', '床'], ['door', '门'],
  ['car', '汽车'], ['lamp', '路灯'], ['building', '建筑'], ['fence', '围墙'],
]
const PROP_GROUPS = [
  ['基础', ['box', 'sphere', 'pillar']],
  ['自然', ['tree', 'rock']],
  ['家具', ['table', 'chair', 'sofa', 'bed', 'door']],
  ['城市', ['car', 'lamp', 'building', 'fence']],
]
const CHAR_ANIMS = [['idle', '站立'], ['walk', '行走'], ['run', '奔跑'], ['wave', '挥手'], ['arms', '举手'], ['sit', '坐下']]
const SCENE_TEMPLATES = [['portrait', '影棚人像'], ['rain', '雨夜街头'], ['forest', '森林空地'], ['interior', '室内对话']]

function makeCharacter(color) {
  const g = new THREE.Group()
  const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(color || '#8f9bb3'), roughness: .72, metalness: .05 })
  const skin = new THREE.MeshStandardMaterial({ color: new THREE.Color('#d8b89a'), roughness: .82 })
  const add = (geo, m, x, y, z) => { const me = new THREE.Mesh(geo, m); me.position.set(x, y, z); me.castShadow = true; g.add(me); return me }
  const torso = add(new THREE.CapsuleGeometry(0.22, 0.52, 6, 14), mat, 0, 1.06, 0)
  const head = add(new THREE.SphereGeometry(0.17, 20, 16), skin, 0, 1.63, 0)
  const legL = add(new THREE.CapsuleGeometry(0.09, 0.52, 4, 10), mat, -0.11, 0.37, 0)
  const legR = add(new THREE.CapsuleGeometry(0.09, 0.52, 4, 10), mat, 0.11, 0.37, 0)
  const armL = add(new THREE.CapsuleGeometry(0.07, 0.48, 4, 10), mat, -0.31, 1.05, 0); armL.rotation.z = 0.12
  const armR = add(new THREE.CapsuleGeometry(0.07, 0.48, 4, 10), mat, 0.31, 1.05, 0); armR.rotation.z = -0.12
  const parts = [torso, head, legL, legR, armL, armR].map(m => ({ m, y: m.position.y, rz: m.rotation.z }))
  g.userData.rig = { armL, armR, legL, legR, torso, head, parts }
  return g
}

function makeProp(model, color) {
  const g = new THREE.Group()
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(color || '#9aa4b2'), roughness: .8, metalness: .04 })
  const add = (geo, mat, x = 0, y = 0, z = 0) => { const me = new THREE.Mesh(geo, mat || m); me.position.set(x, y, z); me.castShadow = true; me.receiveShadow = true; g.add(me); return me }
  if (model === 'sphere') add(new THREE.SphereGeometry(0.55, 28, 20), m, 0, 0.55)
  else if (model === 'pillar') add(new THREE.CylinderGeometry(0.35, 0.4, 1.7, 24), m, 0, 0.85)
  else if (model === 'tree') {
    add(new THREE.CylinderGeometry(0.09, 0.13, 1.25, 10), new THREE.MeshStandardMaterial({ color: '#6b4a2f', roughness: .9 }), 0, 0.62)
    add(new THREE.ConeGeometry(0.72, 1.55, 16), new THREE.MeshStandardMaterial({ color: '#2f7d4d', roughness: .85 }), 0, 1.85)
    add(new THREE.ConeGeometry(0.5, 1.1, 16), new THREE.MeshStandardMaterial({ color: '#3a945c', roughness: .85 }), 0, 2.65)
  } else if (model === 'table') {
    add(new THREE.BoxGeometry(1.6, 0.08, 0.9), m, 0, 0.76)
    ;[[-0.7, -0.36], [0.7, -0.36], [-0.7, 0.36], [0.7, 0.36]].forEach(([x, z]) => add(new THREE.BoxGeometry(0.08, 0.74, 0.08), m, x, 0.37, z))
  } else if (model === 'chair') {
    add(new THREE.BoxGeometry(0.56, 0.06, 0.56), m, 0, 0.46)
    add(new THREE.BoxGeometry(0.56, 0.62, 0.06), m, 0, 0.8, -0.25)
    ;[[-0.24, -0.24], [0.24, -0.24], [-0.24, 0.24], [0.24, 0.24]].forEach(([x, z]) => add(new THREE.BoxGeometry(0.05, 0.44, 0.05), m, x, 0.22, z))
  } else if (model === 'sofa') {
    const fab = new THREE.MeshStandardMaterial({ color: new THREE.Color(color || '#6f7a92'), roughness: .92 })
    add(new THREE.BoxGeometry(1.9, 0.42, 0.86), fab, 0, 0.25)
    add(new THREE.BoxGeometry(1.9, 0.56, 0.2), fab, 0, 0.72, -0.33)
    add(new THREE.BoxGeometry(0.2, 0.5, 0.86), fab, -0.85, 0.52, 0)
    add(new THREE.BoxGeometry(0.2, 0.5, 0.86), fab, 0.85, 0.52, 0)
  } else if (model === 'bed') {
    add(new THREE.BoxGeometry(1.66, 0.3, 2.1), m, 0, 0.2)
    add(new THREE.BoxGeometry(1.56, 0.22, 1.98), new THREE.MeshStandardMaterial({ color: '#e8e4dc', roughness: .95 }), 0, 0.48)
    add(new THREE.BoxGeometry(1.2, 0.16, 0.42), new THREE.MeshStandardMaterial({ color: '#f6f4ef', roughness: .95 }), 0, 0.66, -0.72)
    add(new THREE.BoxGeometry(1.66, 0.7, 0.08), m, 0, 0.35, -1.06)
  } else if (model === 'door') {
    add(new THREE.BoxGeometry(0.14, 2.3, 0.2), m, -0.62, 1.15, 0)
    add(new THREE.BoxGeometry(0.14, 2.3, 0.2), m, 0.62, 1.15, 0)
    add(new THREE.BoxGeometry(1.38, 0.14, 0.2), m, 0, 2.23, 0)
    add(new THREE.BoxGeometry(1.06, 2.12, 0.07), new THREE.MeshStandardMaterial({ color: new THREE.Color(color || '#8a6a4a'), roughness: .8 }), 0, 1.06, 0)
  } else if (model === 'rock') {
    const r = add(new THREE.DodecahedronGeometry(0.72, 0), new THREE.MeshStandardMaterial({ color: new THREE.Color(color || '#7a756c'), roughness: .95, flatShading: true }), 0, 0.46)
    r.rotation.set(0.3, 0.6, 0.15); r.scale.set(1.15, 0.82, 0.98)
  } else if (model === 'fence') {
    add(new THREE.BoxGeometry(2.4, 1.1, 0.16), m, 0, 0.55)
  } else if (model === 'car') {
    const body = new THREE.MeshStandardMaterial({ color: new THREE.Color(color || '#3b6ea8'), roughness: .42, metalness: .35 })
    const dark = new THREE.MeshStandardMaterial({ color: '#17181c', roughness: .9 })
    const glass = new THREE.MeshStandardMaterial({ color: '#a9c4dd', roughness: .18, metalness: .5 })
    add(new THREE.BoxGeometry(1.8, 0.52, 4), body, 0, 0.62)
    add(new THREE.BoxGeometry(1.58, 0.5, 2.1), glass, 0, 1.1, -0.1)
    add(new THREE.BoxGeometry(1.64, 0.12, 2.2), body, 0, 1.38, -0.1)
    ;[[-0.95, 1.3], [0.95, 1.3], [-0.95, -1.3], [0.95, -1.3]].forEach(([x, z]) => { const w = add(new THREE.CylinderGeometry(0.32, 0.32, 0.22, 20), dark, x, 0.32, z); w.rotation.z = Math.PI / 2 })
  } else if (model === 'lamp') {
    const metal = new THREE.MeshStandardMaterial({ color: '#3a3f4b', roughness: .55, metalness: .6 })
    add(new THREE.CylinderGeometry(0.07, 0.1, 3.8, 12), metal, 0, 1.9)
    add(new THREE.BoxGeometry(0.9, 0.07, 0.07), metal, 0.4, 3.72)
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 12), new THREE.MeshStandardMaterial({ color: '#fff3cc', emissive: '#ffd58a', emissiveIntensity: 2.4, roughness: .4 }))
    bulb.position.set(0.82, 3.62, 0); g.add(bulb)
  } else if (model === 'building') {
    const wall = new THREE.MeshStandardMaterial({ color: new THREE.Color(color || '#3a4152'), roughness: .85 })
    add(new THREE.BoxGeometry(2.8, 4.4, 2.4), wall, 0, 2.2)
    add(new THREE.BoxGeometry(3.0, 0.18, 2.6), wall, 0, 4.45)
    const win = new THREE.MeshStandardMaterial({ color: '#ffe6a3', emissive: '#ffcc66', emissiveIntensity: 1.3, roughness: .5 })
    for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) add(new THREE.BoxGeometry(0.62, 0.72, 0.06), win, -0.62 + c * 1.24, 0.95 + r * 1.2, 1.22)
  } else add(new THREE.BoxGeometry(1, 1, 1), m, 0, 0.5)
  return g
}

/* 即梦式 3D 导演台：Three.js 3D 空间里摆角色/道具/机位、调灯光环境与景别，输出镜头画面到画布 */
export default function CanvasDirector3D({ node, sources, onPatch, onClose, onOutput }) {
  const [sc, setSc] = useState(() => ({ ...defaultD3Scene(), ...(node.scene || {}) }))
  const scRef = useRef(sc)
  const [sel, setSel] = useState(null)          // { kind: 'object' | 'camera', id }
  const selRef = useRef(null)
  const [view, setView] = useState('director')  // director | camId
  const viewRef = useRef('director')
  const [mode, setMode] = useState('static')    // static | dynamic
  const modeRef = useRef('static')
  const [split, setSplit] = useState(false)
  const splitRef = useRef(false)
  const [tab, setTab] = useState('obj')         // obj | prop（右栏分组）
  const [q, setQ] = useState('')
  const [agent, setAgent] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [help, setHelp] = useState(true)
  const [aspect, setAspect] = useState('16:9')
  const [srcOpen, setSrcOpen] = useState(false)
  const [propOpen, setPropOpen] = useState(false)
  const [modelsOpen, setModelsOpen] = useState(false)
  const [tplOpen, setTplOpen] = useState(false)
  const [glbAnims, setGlbAnims] = useState({})
  const [recentModels, setRecentModels] = useState(() => { try { const r = JSON.parse(localStorage.getItem('aistudio_d3_models') || '[]'); return Array.isArray(r) ? r : [] } catch (e) { return [] } })
  const mountRef = useRef(null)
  const engineRef = useRef(null)
  const fileRef = useRef(null)
  const modelFileRef = useRef(null)
  const animCb = useRef(null)
  animCb.current = (oid, names) => { setGlbAnims(m => { const old = m[oid]; if (old && old.length === names.length && old.join('|') === names.join('|')) return m; return { ...m, [oid]: names } }) }
  viewRef.current = view; modeRef.current = mode; selRef.current = sel; splitRef.current = split

  const update = (patch) => {
    const prev = scRef.current
    const next = typeof patch === 'function' ? patch(prev) : { ...prev, ...patch }
    scRef.current = next
    setSc(next)
    onPatch && onPatch(next)
  }
  const uid = (p) => p + Date.now().toString(36) + Math.floor(Math.random() * 999)

  /* ---------------- Three.js 引擎 ---------------- */
  useEffect(() => {
    const mount = mountRef.current
    if (!mount) return
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.domElement.className = 'cxe-d3-canvas'
    mount.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    const orbitCam = new THREE.PerspectiveCamera(42, 1, 0.05, 500)
    const shotCam = new THREE.PerspectiveCamera(35, 1, 0.05, 500)
    const orbit = { target: new THREE.Vector3(0, 1.15, 0), dist: 9.5, az: 0.55, el: 0.32 }
    const groundMat = new THREE.MeshStandardMaterial({ color: '#242424', roughness: 1, transparent: true, opacity: .5 })
    const ground = new THREE.Mesh(new THREE.CircleGeometry(60, 72), groundMat)
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.position.y = -0.002
    scene.add(ground)
    const grid = new THREE.GridHelper(40, 40, 0x5a6072, 0x33384a)
    grid.material.transparent = true; grid.material.opacity = .55; grid.position.y = 0.001
    scene.add(grid)
    const ambient = new THREE.AmbientLight('#ffffff', 0.42)
    const keyL = new THREE.DirectionalLight('#ffffff', 3.4)
    keyL.castShadow = true
    keyL.shadow.mapSize.set(1024, 1024)
    keyL.shadow.camera.left = -14; keyL.shadow.camera.right = 14; keyL.shadow.camera.top = 14; keyL.shadow.camera.bottom = -14
    keyL.shadow.camera.near = 0.5; keyL.shadow.camera.far = 80; keyL.shadow.bias = -0.0004
    const fillL = new THREE.DirectionalLight('#ffffff', 2)
    const rimL = new THREE.DirectionalLight('#ffffff', 1)
    scene.add(ambient, keyL, keyL.target, fillL, fillL.target, rimL, rimL.target)
    const objGroup = new THREE.Group()
    scene.add(objGroup)
    let outline = null
    const mdMap = {}
    const texCache = {}
    const gltfCache = {}
    const loadGltf = (url) => { if (!gltfCache[url]) gltfCache[url] = new Promise((res, rej) => new GLTFLoader().load(url, res, undefined, rej)); return gltfCache[url] }
    const mixers = []
    const charRigs = {}
    let raf = 0
    const drag = { mode: '', lastX: 0, lastY: 0, oid: '', plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit: new THREE.Vector3(), startPos: null, moved: false }
    const ray = new THREE.Raycaster()
    const ndc = new THREE.Vector2()

    const dirLightPos = (light, target, azDeg, elDeg, R = 16) => {
      const az = (azDeg || 0) * Math.PI / 180, el = (elDeg || 0) * Math.PI / 180
      light.position.set(target.x + R * Math.cos(el) * Math.sin(az), target.y + R * Math.sin(el), target.z + R * Math.cos(el) * Math.cos(az))
      light.target.position.copy(target); light.target.updateMatrixWorld()
    }
    const makeBillboard = (o) => {
      const g = new THREE.Group()
      const w = 1.25, h = 1.9
      const mat = new THREE.MeshStandardMaterial({ color: '#aab2c2', roughness: .9 })
      const me = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat)
      me.position.y = h / 2; me.castShadow = true; me.receiveShadow = true
      g.add(me)
      if (o.image) {
        const load = (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace
          const iw = (tex.image && tex.image.width) || 1, ih = (tex.image && tex.image.height) || 1
          const hh = 1.9, ww = Math.max(0.7, Math.min(2.6, hh * iw / ih))
          me.geometry.dispose(); me.geometry = new THREE.PlaneGeometry(ww, hh); me.position.y = hh / 2
          mat.map = tex; mat.color.set('#ffffff'); mat.needsUpdate = true
        }
        if (texCache[o.image]) load(texCache[o.image])
        else { const t = new THREE.TextureLoader().load(o.image, (tx) => { texCache[o.image] = tx; load(tx) }, undefined, () => {}) }
      }
      return g
    }
    const buildObj = (o) => {
      const p0 = o.pos || [0, 0, 0]
      const rotY0 = ((Number(o.rotY) || 0) * Math.PI) / 180
      const k0 = Number(o.scale) || 1
      if (o.kind === 'model') {
        const g = new THREE.Group()
        g.position.set(Number(p0[0]) || 0, Number(p0[1]) || 0, Number(p0[2]) || 0)
        g.rotation.y = rotY0; g.scale.set(k0, k0, k0); g.userData.oid = o.id
        const phMat = new THREE.MeshStandardMaterial({ color: '#7b8498', roughness: .8, transparent: true, opacity: .5 })
        const ph = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.8, 0.9), phMat); ph.position.y = 0.9; ph.castShadow = true; ph.userData.oid = o.id; g.add(ph)
        const oid = o.id
        if (o.modelUrl) {
          loadGltf(o.modelUrl).then(gltf => {
            if (!objGroup.children.includes(g)) return
            if (ph.parent === g) { g.remove(ph); ph.geometry.dispose(); phMat.dispose() }
            let root
            try { root = cloneSkeleton(gltf.scene) } catch (e) { root = gltf.scene.clone(true) }
            root.traverse(x => { if (x.isMesh) { x.castShadow = true; x.receiveShadow = true; if (x.geometry && !x.geometry.attributes.normal) { try { x.geometry.computeVertexNormals() } catch (e) {} } } })
            const b1 = new THREE.Box3().setFromObject(root); const sz = b1.getSize(new THREE.Vector3())
            const kk = 1.8 / Math.max(0.01, sz.y || 1)
            root.scale.setScalar(kk); root.updateMatrixWorld(true)
            const b2 = new THREE.Box3().setFromObject(root)
            root.position.x -= (b2.min.x + b2.max.x) / 2; root.position.z -= (b2.min.z + b2.max.z) / 2; root.position.y -= b2.min.y
            root.traverse(x => { x.userData.oid = oid })
            g.add(root)
            const names = (gltf.animations || []).map(a => a.name || '动画')
            g.userData.anims = names
            if (animCb.current) animCb.current(oid, names)
            if (gltf.animations && gltf.animations.length) {
              try {
                const mixer = new THREE.AnimationMixer(root)
                const actions = gltf.animations.map(a => mixer.clipAction(a))
                const want = (o.anim && names.includes(o.anim)) ? names.indexOf(o.anim) : 0
                actions[want].reset().play()
                mixers.push({ oid, mixer, actions, names, cur: want })
              } catch (e) {}
            }
            if (outline && selRef.current && selRef.current.kind === 'object' && selRef.current.id === oid) setOutline(oid)
          }).catch(() => { phMat.color.set('#a25b5b'); phMat.opacity = .85; if (animCb.current) animCb.current(oid, []) })
        } else if (animCb.current) animCb.current(oid, [])
        return g
      }
      const g = o.kind === 'character' ? makeCharacter(o.color) : (o.kind === 'prop' ? makeProp(o.model, o.color) : makeBillboard(o))
      g.position.set(Number(p0[0]) || 0, Number(p0[1]) || 0, Number(p0[2]) || 0)
      g.rotation.y = rotY0
      g.scale.set(k0, k0, k0)
      g.userData.oid = o.id
      g.traverse(x => { x.userData.oid = o.id; if (x.isMesh) { x.castShadow = true; x.receiveShadow = true } })
      if (o.kind === 'character' && g.userData.rig) charRigs[o.id] = g.userData.rig
      return g
    }
    const setOutline = (oid) => {
      if (outline) { scene.remove(outline); outline.geometry && outline.geometry.dispose && outline.geometry.dispose(); outline = null }
      if (!oid) return
      const og = objGroup.children.find(c => c.userData.oid === oid)
      if (!og) return
      outline = new THREE.BoxHelper(og, 0x8fa2ff)
      scene.add(outline)
    }
    const applyScene = (s) => {
      scene.background = new THREE.Color(s.bg || '#171717')
      ground.visible = s.showGround !== false
      groundMat.color.set(s.ground || '#242424')
      groundMat.opacity = Math.max(0, Math.min(1, (Number(s.groundOpacity) || 0) / 100))
      grid.visible = s.showGrid !== false
      renderer.toneMappingExposure = Number(s.exposure) || 1
      ambient.intensity = 0.42
      keyL.color.set(s.key?.color || '#ffffff'); keyL.intensity = Math.max(0, Number(s.key?.intensity) || 0); keyL.visible = (Number(s.key?.intensity) || 0) > 0
      keyL.castShadow = s.key?.castShadow !== false
      dirLightPos(keyL, orbit.target, Number(s.key?.az) || 0, Number(s.key?.el) || 45)
      fillL.color.set(s.fill?.color || '#ffffff'); fillL.intensity = Math.max(0, Number(s.fill?.intensity) || 0)
      dirLightPos(fillL, orbit.target, (Number(s.key?.az) || 0) + 135, 24)
      rimL.color.set(s.rim?.color || '#ffffff'); rimL.intensity = Math.max(0, Number(s.rim?.intensity) || 0)
      dirLightPos(rimL, orbit.target, (Number(s.key?.az) || 0) - 150, 30)
      while (objGroup.children.length) { const c = objGroup.children.pop(); c.traverse(x => { if (x.geometry && !x.userData.keepGeo) x.geometry.dispose && x.geometry.dispose() }) }
      mixers.length = 0
      Object.keys(charRigs).forEach(k => delete charRigs[k])
      ;(s.objects || []).forEach(o => objGroup.children.push(buildObj(o)))
      const sr = selRef.current
      if (sr && sr.kind === 'object') setOutline(sr.id); else setOutline(null)
    }
    const applyShotCam = (cam) => {
      if (!cam) return
      shotCam.fov = Number(cam.fov) || 35
      shotCam.position.fromArray(cam.pos || [5, 2.5, 6])
      shotCam.lookAt(new THREE.Vector3().fromArray(cam.target || [0, 1.1, 0]))
      shotCam.updateProjectionMatrix()
    }
    const orbitPose = () => {
      const p = [
        orbit.target.x + orbit.dist * Math.cos(orbit.el) * Math.sin(orbit.az),
        orbit.target.y + orbit.dist * Math.sin(orbit.el),
        orbit.target.z + orbit.dist * Math.cos(orbit.el) * Math.cos(orbit.az),
      ]
      return { pos: p, target: [orbit.target.x, orbit.target.y, orbit.target.z], fov: 42 }
    }
    const pickCameraDef = () => {
      const s = scRef.current
      const v = viewRef.current
      if (v === 'director') return { ...orbitPose(), name: '导演视角' }
      const c = (s.cameras || []).find(x => x.id === v) || (s.cameras || [])[0]
      return c ? { pos: c.pos, target: c.target, fov: c.fov, name: c.name } : { ...orbitPose(), name: '导演视角' }
    }
    let dynStart = performance.now()
    const renderFrame = (now) => {
      raf = requestAnimationFrame(renderFrame)
      const W = mount.clientWidth || 800, H = mount.clientHeight || 500
      if (renderer.domElement.width !== Math.round(W * renderer.getPixelRatio()) || renderer.domElement.height !== Math.round(H * renderer.getPixelRatio())) {
        renderer.setSize(W, H, false)
        orbitCam.aspect = W / H; orbitCam.updateProjectionMatrix()
        shotCam.aspect = W / H; shotCam.updateProjectionMatrix()
      }
      // 导演视角相机
      const op = orbitPose()
      orbitCam.position.fromArray(op.pos); orbitCam.lookAt(new THREE.Vector3().fromArray(op.target))
      /* 角色动作 & GLB 骨骼动画 */
      const prevT = renderFrame._t || now
      renderFrame._t = now
      const dtF = Math.min(0.05, Math.max(0.001, (now - prevT) / 1000))
      for (let mi = 0; mi < mixers.length; mi++) { try { mixers[mi].mixer.update(dtF) } catch (e) {} }
      const so = scRef.current.objects || []
      if (so.length && Object.keys(charRigs).length) {
        const byId = {}
        so.forEach(o => { byId[o.id] = o })
        const tA = now / 1000
        Object.keys(charRigs).forEach(oid => {
          const rig = charRigs[oid]
          const anim = (byId[oid] && byId[oid].anim) || 'idle'
          rig.parts.forEach(p => { p.m.position.y = p.y; p.m.rotation.x = 0; p.m.rotation.z = p.rz })
          if (anim === 'walk') { const sn = Math.sin(tA * 5.2); rig.legL.rotation.x = sn * .55; rig.legR.rotation.x = -sn * .55; rig.armL.rotation.x = -sn * .42; rig.armR.rotation.x = sn * .42 }
          else if (anim === 'run') { const sn = Math.sin(tA * 9); rig.legL.rotation.x = sn * .9; rig.legR.rotation.x = -sn * .9; rig.armL.rotation.x = -sn * .8; rig.armR.rotation.x = sn * .8; rig.torso.rotation.x = .16 }
          else if (anim === 'wave') { rig.armR.rotation.z = -2.25 + Math.sin(tA * 7.5) * .28 }
          else if (anim === 'arms') { rig.armL.rotation.z = 2.25; rig.armR.rotation.z = -2.25 }
          else if (anim === 'sit') { rig.parts.forEach(p => { p.m.position.y = p.y - .3 }); rig.legL.rotation.x = -1.35; rig.legR.rotation.x = -1.35; rig.armL.rotation.x = -.5; rig.armR.rotation.x = -.5 }
        })
      }
      dirLightPos(keyL, orbit.target, Number(scRef.current.key?.az) || 0, Number(scRef.current.key?.el) || 45)
      const s = scRef.current
      let camForView = orbitCam
      if (modeRef.current === 'dynamic') {
        const cams = s.cameras || []
        if (cams.length) {
          const seg = cams.length > 1 ? 3.2 : 12
          const tt = ((now - dynStart) / 1000) % (seg * Math.max(1, cams.length))
          const i = Math.floor(tt / seg) % cams.length
          const j = (i + 1) % cams.length
          let k = (tt % seg) / seg
          k = k < .82 ? 0 : (k - .82) / .18
          k = k * k * (3 - 2 * k)
          const a = cams[i], b = cams[j]
          const p = [0, 1, 2].map(n => (Number(a.pos?.[n]) || 0) * (1 - k) + (Number(b.pos?.[n]) || 0) * k)
          const t = [0, 1, 2].map(n => (Number(a.target?.[n]) || 0) * (1 - k) + (Number(b.target?.[n]) || 0) * k)
          shotCam.fov = (Number(a.fov) || 35) * (1 - k) + (Number(b.fov) || 35) * k
          shotCam.position.fromArray(p); shotCam.lookAt(new THREE.Vector3().fromArray(t)); shotCam.updateProjectionMatrix()
          camForView = shotCam
        } else camForView = orbitCam
      } else if (viewRef.current !== 'director') {
        const c = (s.cameras || []).find(x => x.id === viewRef.current) || (s.cameras || [])[0]
        if (c) { applyShotCam(c); camForView = shotCam } else camForView = orbitCam
      }
      if (outline) outline.update()
      if (splitRef.current && modeRef.current !== 'dynamic') {
        const scC = (s.cameras || []).find(x => x.id === viewRef.current) || (s.cameras || [])[0]
        if (scC) applyShotCam(scC)
        renderer.setScissorTest(true)
        const half = Math.floor(W / 2)
        renderer.setViewport(0, 0, half, H); renderer.setScissor(0, 0, half, H)
        orbitCam.aspect = half / H; orbitCam.updateProjectionMatrix()
        renderer.render(scene, orbitCam)
        renderer.setViewport(half, 0, W - half, H); renderer.setScissor(half, 0, W - half, H)
        shotCam.aspect = (W - half) / H; shotCam.updateProjectionMatrix()
        renderer.render(scene, shotCam)
        renderer.setScissorTest(false)
      } else {
        renderer.setViewport(0, 0, W, H)
        camForView.aspect = W / H; camForView.updateProjectionMatrix()
        renderer.render(scene, camForView)
      }
    }
    raf = requestAnimationFrame(renderFrame)

    /* ---- 指针交互：选择 / 拖拽移动 / 旋转导演视角 ---- */
    const el = renderer.domElement
    const getNDC = (ev) => { const r = el.getBoundingClientRect(); ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1) }
    const onDown = (ev) => {
      if (ev.button !== 0) return
      drag.lastX = ev.clientX; drag.lastY = ev.clientY; drag.moved = false
      const editingDirector = modeRef.current !== 'dynamic' && viewRef.current === 'director'
      getNDC(ev); ray.setFromCamera(ndc, orbitCam)
      const hits = ray.intersectObjects(objGroup.children, true)
      if (hits.length) {
        let og = hits[0].object; while (og && !og.userData.oid) og = og.parent
        if (og) {
          const oid = og.userData.oid
          setSel({ kind: 'object', id: oid }); setTab('prop')
          if (!editingDirector) return
          drag.mode = 'move'; drag.oid = oid
          const hitP = new THREE.Vector3(); ray.ray.intersectPlane(drag.plane, hitP)
          drag.hit.copy(hitP)
          drag.startPos = [og.position.x, og.position.y, og.position.z]
          return
        }
      }
      if (editingDirector) { drag.mode = 'orbit'; setSel(null) }
    }
    const onMove = (ev) => {
      if (!drag.mode) return
      const dx = ev.clientX - drag.lastX, dy = ev.clientY - drag.lastY
      drag.lastX = ev.clientX; drag.lastY = ev.clientY
      if (drag.mode === 'orbit') {
        orbit.az -= dx * 0.006
        orbit.el = Math.max(-0.15, Math.min(1.35, orbit.el + dy * 0.005))
      } else if (drag.mode === 'move') {
        getNDC(ev); ray.setFromCamera(ndc, orbitCam)
        const hitP = new THREE.Vector3()
        if (ray.ray.intersectPlane(drag.plane, hitP)) {
          const og = objGroup.children.find(c => c.userData.oid === drag.oid)
          if (og) {
            og.position.x = drag.startPos[0] + (hitP.x - drag.hit.x)
            og.position.z = Math.max(-40, Math.min(40, drag.startPos[2] + (hitP.z - drag.hit.z)))
            drag.moved = true
          }
        }
      }
    }
    const onUp = () => {
      if (drag.mode === 'move' && drag.moved) {
        const og = objGroup.children.find(c => c.userData.oid === drag.oid)
        if (og) {
          const nx = +og.position.x.toFixed(2), nz = +og.position.z.toFixed(2)
          update(s => ({ ...s, objects: (s.objects || []).map(o => o.id === drag.oid ? { ...o, pos: [nx, Number(o.pos?.[1]) || 0, nz] } : o) }))
        }
      }
      drag.mode = ''
    }
    const onWheel = (ev) => {
      if (modeRef.current === 'dynamic' || viewRef.current !== 'director') return
      ev.preventDefault()
      orbit.dist = Math.max(2.2, Math.min(42, orbit.dist * (ev.deltaY > 0 ? 1.09 : 0.92)))
    }
    el.addEventListener('pointerdown', onDown); window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp)
    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('contextmenu', e => e.preventDefault())

    const keys = {}
    const onKeyDown = (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest('input,textarea,select')) return
      keys[ev.key.toLowerCase()] = true
    }
    const onKeyUp = (ev) => { keys[ev.key.toLowerCase()] = false }
    window.addEventListener('keydown', onKeyDown); window.addEventListener('keyup', onKeyUp)
    const keyLoop = setInterval(() => {
      if (modeRef.current === 'dynamic' || viewRef.current !== 'director') return
      const sp = keys.shift ? 0.55 : 0.22
      let moved = false
      const fwd = new THREE.Vector3(-Math.sin(orbit.az), 0, -Math.cos(orbit.az))
      const right = new THREE.Vector3(Math.cos(orbit.az), 0, -Math.sin(orbit.az))
      if (keys.w) { orbit.target.addScaledVector(fwd, sp); moved = true }
      if (keys.s) { orbit.target.addScaledVector(fwd, -sp); moved = true }
      if (keys.a) { orbit.target.addScaledVector(right, -sp); moved = true }
      if (keys.d) { orbit.target.addScaledVector(right, sp); moved = true }
      if (keys.q) { orbit.target.y = Math.max(0, orbit.target.y - sp * .6); moved = true }
      if (keys.e) { orbit.target.y = Math.min(12, orbit.target.y + sp * .6); moved = true }
      if (keys.i) { orbit.el = Math.min(1.35, orbit.el + 0.02); moved = true }
      if (keys.k) { orbit.el = Math.max(-0.15, orbit.el - 0.02); moved = true }
      if (keys.j) { orbit.az += 0.022; moved = true }
      if (keys.l) { orbit.az -= 0.022; moved = true }
      if (moved) { orbit.target.x = Math.max(-30, Math.min(30, orbit.target.x)); orbit.target.z = Math.max(-30, Math.min(30, orbit.target.z)) }
    }, 16)

    const renderShot = (camDef, W, H) => {
      const prevPR = renderer.getPixelRatio()
      const prevSize = new THREE.Vector2(); renderer.getSize(prevSize)
      const outCam = new THREE.PerspectiveCamera(Number(camDef.fov) || 35, W / H, 0.05, 500)
      outCam.position.fromArray(camDef.pos || [5, 2.5, 6])
      outCam.lookAt(new THREE.Vector3().fromArray(camDef.target || [0, 1.1, 0]))
      if (outline) outline.visible = false
      renderer.setPixelRatio(1); renderer.setSize(W, H, false)
      renderer.render(scene, outCam)
      const data = renderer.domElement.toDataURL('image/png')
      if (outline) outline.visible = true
      renderer.setPixelRatio(prevPR); renderer.setSize(prevSize.x, prevSize.y, false)
      return data
    }

    const engine = {
      applyScene, applyShotCam, pixelRatio: () => renderer.getPixelRatio(),
      setSelection: (sr) => setOutline(sr && sr.kind === 'object' ? sr.id : null),
      focusObject: (oid) => {
        const og = objGroup.children.find(c => c.userData.oid === oid)
        if (og) { orbit.target.set(og.position.x, 1.1, og.position.z) }
      },
      directorPose: orbitPose, pickCameraDef, renderShot,
      resetView: () => { orbit.target.set(0, 1.15, 0); orbit.dist = 9.5; orbit.az = 0.55; orbit.el = 0.32 },
      setOrbitFromCamera: (cam) => {
        if (!cam) return
        const t = new THREE.Vector3().fromArray(cam.target || [0, 1.1, 0])
        const p = new THREE.Vector3().fromArray(cam.pos || [5, 2.5, 6])
        const d = p.clone().sub(t); const dist = Math.max(1.5, d.length())
        orbit.target.copy(t); orbit.dist = dist
        orbit.el = Math.max(-0.15, Math.min(1.35, Math.asin(d.y / dist)))
        orbit.az = Math.atan2(d.x, d.z)
      },
      restartDynamic: () => { dynStart = performance.now() },
    }
    engineRef.current = engine
    applyScene(scRef.current)
    engine.setSelection(selRef.current)

    return () => {
      cancelAnimationFrame(raf); clearInterval(keyLoop)
      el.removeEventListener('pointerdown', onDown); window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp)
      el.removeEventListener('wheel', onWheel); window.removeEventListener('keydown', onKeyDown); window.removeEventListener('keyup', onKeyUp)
      renderer.dispose()
      if (el.parentElement) el.parentElement.removeChild(el)
      engineRef.current = null
    }
  }, [])

  useEffect(() => { const E = engineRef.current; if (E) E.applyScene(sc) }, [sc])
  useEffect(() => { const E = engineRef.current; if (E) E.setSelection(sel) }, [sel])
  useEffect(() => { if (mode === 'dynamic') { const E = engineRef.current; if (E) E.restartDynamic() } }, [mode])

  /* ---------------- 场景编辑操作 ---------------- */
  const curCams = sc.cameras || []
  const curObjs = sc.objects || []
  const activeCamId = view !== 'director' ? view : (curCams[0] ? curCams[0].id : '')
  const defaultCamPos = () => { const E = engineRef.current; const p = E ? E.directorPose() : { pos: [5, 2.6, 6], target: [0, 1.1, 0] }; return p }

  const addObject = (kind, model) => {
    const d = defaultCamPos()
    const n = curObjs.length
    const propLb = (PROP_MODELS.find(p => p[0] === model) || ['', '道具'])[1]
    const o = { id: uid('o'), kind, model: model || '', name: kind === 'character' ? '角色 ' + (curObjs.filter(x => x.kind === 'character').length + 1) : (kind === 'billboard' ? '图片 ' + (curObjs.filter(x => x.kind === 'billboard').length + 1) : propLb + ' ' + (curObjs.filter(x => x.kind === 'prop' && x.model === model).length + 1)), pos: [Math.round(((n % 5) - 2) * 1.4 * 10) / 10, 0, 0], rotY: 0, scale: 1, color: kind === 'character' ? '#8f9bb3' : '#9aa4b2' }
    update(s => ({ ...s, objects: [...(s.objects || []), o] }))
    setSel({ kind: 'object', id: o.id }); setTab('prop')
    setStatus('已添加' + o.name)
  }
  const addBillboard = (src) => {
    const n = curObjs.length
    const o = { id: uid('o'), kind: 'billboard', name: src.name || ('图片 ' + (curObjs.filter(x => x.kind === 'billboard').length + 1)), pos: [Math.round(((n % 5) - 2) * 1.4 * 10) / 10, 0, 0], rotY: 0, scale: 1, image: src.url }
    update(s => ({ ...s, objects: [...(s.objects || []), o] }))
    setSel({ kind: 'object', id: o.id }); setTab('prop'); setSrcOpen(false)
    setStatus('已添加图片立牌：' + o.name)
  }
  const addModel = (src) => {
    const n = curObjs.length
    const o = { id: uid('o'), kind: 'model', name: src.name || ('模型 ' + (curObjs.filter(x => x.kind === 'model').length + 1)), modelUrl: src.url, pos: [Math.round(((n % 5) - 2) * 1.6 * 10) / 10, 0, 0], rotY: 0, scale: 1, anim: '' }
    update(s => ({ ...s, objects: [...(s.objects || []), o] }))
    setSel({ kind: 'object', id: o.id }); setTab('prop'); setModelsOpen(false)
    setStatus('已加载模型：' + o.name)
  }
  const uploadModel = async (f) => {
    if (!f) return
    setBusy(true); setStatus('正在上传模型 ' + f.name + '…')
    try {
      const fd = new FormData(); fd.append('file', f)
      const r = await fetch('/api/uploads/model', { method: 'POST', body: fd })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.detail || ('HTTP ' + r.status))
      const rec = { url: j.url, name: j.name || f.name.replace(/\.[^.]+$/, ''), at: Date.now() }
      const list = [rec, ...recentModels.filter(x => x.url !== rec.url)].slice(0, 8)
      setRecentModels(list)
      try { localStorage.setItem('aistudio_d3_models', JSON.stringify(list)) } catch (e) {}
      addModel(rec)
    } catch (e) { setStatus('模型上传失败：' + (e.message || e)) }
    setBusy(false)
  }
  const dupSel = () => {
    if (!sel) return
    if (sel.kind === 'object') {
      const o = curObjs.find(x => x.id === sel.id); if (!o) return
      const c = { ...o, id: uid('o'), name: (o.name || '对象') + ' 副本', pos: [+((Number(o.pos?.[0]) || 0) + 1.2).toFixed(1), Number(o.pos?.[1]) || 0, Number(o.pos?.[2]) || 0] }
      update(s => ({ ...s, objects: [...(s.objects || []), c] }))
      setSel({ kind: 'object', id: c.id }); setTab('prop')
      setStatus('已复制：' + c.name)
    } else if (sel.kind === 'camera') {
      const c = curCams.find(x => x.id === sel.id); if (!c) return
      const nc = { ...c, id: uid('c'), name: '机位 ' + (curCams.length + 1), pos: [+((Number(c.pos?.[0]) || 0) + 1.2).toFixed(2), c.pos?.[1] || 2.4, c.pos?.[2] || 4.5] }
      update(s => ({ ...s, cameras: [...(s.cameras || []), nc] }))
      setSel({ kind: 'camera', id: nc.id }); setView(nc.id); setTab('prop')
      setStatus('已复制：' + nc.name)
    }
  }
  const applyTemplate = (key) => {
    const mk = (kind, model, x, z, extra) => { const ex = extra || {}; return { id: uid('o'), kind, model: model || '', name: ex.name || (kind === 'character' ? '角色' : '道具'), pos: [x, 0, z], rotY: 0, scale: 1, color: kind === 'character' ? '#8f9bb3' : '#9aa4b2', ...ex } }
    const cam = (name, pos, target, fov) => ({ id: uid('c'), name, pos, target, fov: fov || 35 })
    let env = 'studio', objects = [], cameras = [], extra = {}, label = ''
    if (key === 'portrait') {
      label = '影棚人像'
      objects = [mk('character', '', 0, 0, { name: '角色 1', anim: 'wave' })]
      cameras = [cam('机位 1', [3.8, 1.6, 4.6], [0, 1.25, 0], 32), cam('机位 2', [1.7, 1.55, 2.5], [0, 1.45, 0], 24), cam('机位 3', [-5.4, 2.8, 6.4], [0, 1.1, 0], 40)]
    } else if (key === 'rain') {
      label = '雨夜街头'; env = 'night'
      extra = { bg: '#070b16', ground: '#10131c', fill: { color: '#3d4a7a', intensity: 1.2 }, rim: { color: '#ff9d5c', intensity: 2.0 } }
      objects = [
        mk('character', '', -0.8, 0.4, { name: '角色 1', rotY: 80 }), mk('character', '', 0.8, 0.4, { name: '角色 2', rotY: -80 }),
        mk('prop', 'lamp', -2.8, -1.4, { name: '路灯 1' }), mk('prop', 'lamp', 2.8, -1.4, { name: '路灯 2' }),
        mk('prop', 'building', -3.6, -4.2, { name: '建筑 1', color: '#2b3242' }), mk('prop', 'building', 0.2, -5.2, { name: '建筑 2', color: '#242a38' }), mk('prop', 'building', 4.0, -4.2, { name: '建筑 3', color: '#2b3242' }),
      ]
      cameras = [cam('机位 1', [4.8, 2.2, 5.6], [0, 1.1, 0]), cam('机位 2', [-4.4, 1.6, 4.4], [0, 1.1, 0]), cam('机位 3', [0, 4.8, 8.6], [0, 1.0, -0.4], 32)]
    } else if (key === 'forest') {
      label = '森林空地'; env = 'day'
      objects = [
        mk('character', '', 0, 0.2, { name: '角色 1', anim: 'walk' }),
        mk('prop', 'tree', -2.4, -1.2, { name: '树 1', scale: 1.25 }), mk('prop', 'tree', 2.2, -1.6, { name: '树 2', scale: 1.1 }),
        mk('prop', 'tree', -1.4, -3.4, { name: '树 3', scale: 1.4 }), mk('prop', 'tree', 3.4, -3.6, { name: '树 4', scale: 1.3 }),
        mk('prop', 'rock', 1.4, 0.8, { name: '岩石 1' }),
      ]
      cameras = [cam('机位 1', [4.4, 1.9, 5.4], [0, 1.15, 0], 35), cam('机位 2', [-3.8, 1.4, 4.2], [0, 1.15, 0], 35)]
    } else if (key === 'interior') {
      label = '室内对话'; env = 'studio'
      extra = { bg: '#241f1c', ground: '#3a2f26', groundOpacity: 70 }
      objects = [
        mk('prop', 'table', 0, 0, { name: '桌子' }),
        mk('character', '', -1.1, 0.7, { name: '角色 1', rotY: 180, anim: 'sit' }), mk('character', '', 1.1, 0.7, { name: '角色 2', rotY: 180, anim: 'sit' }),
        mk('prop', 'chair', -1.1, 0.05, { name: '椅子 1' }), mk('prop', 'chair', 1.1, 0.05, { name: '椅子 2' }),
        mk('prop', 'door', 0, -3.6, { name: '门' }),
      ]
      cameras = [cam('机位 1', [3.6, 1.7, 4.4], [0, 1.0, 0.2], 35), cam('机位 2', [-3.2, 1.5, 3.8], [0, 1.0, 0.2], 35)]
    }
    const p = D3_ENV_PRESETS[env]
    const next = { ...sc, env, bg: p.bg, ground: p.ground, key: { ...(sc.key || {}), color: p.key, intensity: p.keyI, az: p.keyAz, el: p.keyEl, castShadow: true }, fill: { color: p.fill, intensity: p.fillI }, rim: { color: p.rim, intensity: p.rimI }, objects, cameras, activeCam: cameras[0] ? cameras[0].id : 'c1', ...extra }
    update(next)
    setView('director'); setSel(null); setTplOpen(false); setTab('obj')
    setStatus('已套用场景模板：' + label + '（' + objects.length + ' 对象 · ' + cameras.length + ' 机位）')
  }
  const addCamera = (fromView) => {
    const d = defaultCamPos()
    const cams = curCams
    const c = { id: uid('c'), name: '机位 ' + (cams.length + 1), pos: (fromView || d).pos.map(v => +Number(v).toFixed(2)), target: (fromView || d).target.map(v => +Number(v).toFixed(2)), fov: 35 }
    update(s => ({ ...s, cameras: [...(s.cameras || []), c] }))
    setView(c.id); setSel({ kind: 'camera', id: c.id }); setTab('prop')
    setStatus('已添加 ' + c.name + '（当前导演视角机位）')
  }
  const delSel = () => {
    if (!sel) return
    if (sel.kind === 'object') { update(s => ({ ...s, objects: (s.objects || []).filter(o => o.id !== sel.id) })); setSel(null) }
    else if (curCams.length > 1) {
      const rest = curCams.filter(c => c.id !== sel.id)
      update(s => ({ ...s, cameras: rest, activeCam: rest[0].id }))
      if (view === sel.id) setView('director')
      setSel(null)
    } else setStatus('至少保留一个机位')
  }
  const patchSel = (patch) => {
    if (!sel) return
    if (sel.kind === 'object') update(s => ({ ...s, objects: (s.objects || []).map(o => o.id === sel.id ? { ...o, ...patch } : o) }))
    else update(s => ({ ...s, cameras: (s.cameras || []).map(c => c.id === sel.id ? { ...c, ...patch } : c) }))
  }
  const patchPos = (idx, v) => {
    const cur = sel.kind === 'object' ? (curObjs.find(o => o.id === sel.id) || {}) : (curCams.find(c => c.id === sel.id) || {})
    const arr = [...(cur.pos || [0, 0, 0])]; arr[idx] = v
    patchSel({ pos: arr })
  }
  const patchTarget = (idx, v) => {
    const cur = curCams.find(c => c.id === sel.id) || {}
    const arr = [...(cur.target || [0, 1.1, 0])]; arr[idx] = v
    patchSel({ target: arr })
  }
  const applyPreset = (k) => {
    const p = D3_ENV_PRESETS[k]; if (!p) return
    update(s => ({ ...s, env: k, bg: p.bg, ground: p.ground, key: { ...(s.key || {}), color: p.key, intensity: p.keyI, az: p.keyAz, el: p.keyEl, castShadow: true }, fill: { color: p.fill, intensity: p.fillI }, rim: { color: p.rim, intensity: p.rimI } }))
  }

  /* ---------------- 输出镜头到画布 ---------------- */
  const outSize = () => aspect === '9:16' ? [720, 1280] : aspect === '1:1' ? [1024, 1024] : [1280, 720]
  const doOutput = async () => {
    const E = engineRef.current
    if (!E || busy) return
    setBusy(true)
    try {
      const [W, H] = outSize()
      const cams = curCams.length ? curCams : [{ id: 'c1', name: '机位 1', pos: E.directorPose().pos, target: E.directorPose().target, fov: 42 }]
      let defs = []
      if (mode === 'dynamic') defs = cams.map(c => ({ ...c, label: c.name }))
      else {
        const want = view !== 'director' ? (cams.find(c => c.id === view) || cams[0]) : (sel && sel.kind === 'camera' ? (cams.find(c => c.id === sel.id) || cams[0]) : cams[0])
        defs = [{ ...want, label: want.name || '镜头' }]
      }
      let ok = 0
      for (const d of defs) {
        const data = E.renderShot(d, W, H)
        ok += 1
        if (onOutput) await onOutput(data, { name: d.label || '3D镜头', camId: d.id, aspect })
        await new Promise(r => setTimeout(r, 120))
      }
      setStatus('已输出 ' + ok + ' 个镜头到画布' + (mode === 'dynamic' ? '（全部机位）' : ''))
    } catch (e) { setStatus('输出失败：' + (e.message || e)) }
    setBusy(false)
  }

  /* ---------------- Agent 搭景（规则解析） ---------------- */
  const runAgent = () => {
    const txt = agent.trim()
    if (!txt) return
    if (/清空|重置|全部删除/.test(txt)) {
      update(s => ({ ...s, objects: [], cameras: [{ id: 'c1', name: '机位 1', pos: [5.2, 2.6, 6.2], target: [0, 1.1, 0], fov: 35 }], activeCam: 'c1' }))
      setView('director'); setSel(null); setAgent(''); setStatus('已清空场景'); return
    }
    let env = sc.env
    if (/夜景|夜晚|夜|雨夜/.test(txt)) env = 'night'
    else if (/白天|日景|阳光|晴天/.test(txt)) env = 'day'
    else if (/纯黑|黑底/.test(txt)) env = 'black'
    else if (/影棚/.test(txt)) env = 'studio'
    const p = D3_ENV_PRESETS[env]
    const objs = [...(sc.objects || [])]
    const cams = [...(curCams)]
    const added = []
    const CN_NUM = { '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6 }
    const toNum = (s) => { if (!s) return 0; if (/\d/.test(s)) return Number(s); let n = 0; for (const ch of String(s)) if (CN_NUM[ch]) n = n * 10 + CN_NUM[ch]; return n }
    const numMatch = txt.match(/([一二两三四五六\d]+)\s*(个|名|位)?\s*(角色|人物|人|模特|演员)/)
    let nChar = /角色|人物|人|模特|演员|剑客|少女|少年|侠|兵|主角/.test(txt) ? Math.max(1, Math.min(6, toNum(numMatch && numMatch[1]) || 1)) : 0
    const side = { x: 0, z: 0 }
    if (/左侧|左边|左/.test(txt)) side.x = -2.2
    if (/右侧|右边|右/.test(txt)) side.x = 2.2
    if (/前方|前面|中间|中央/.test(txt)) side.z = -1.2
    if (/后方|后面|背景/.test(txt)) side.z = 1.6
    for (let i = 0; i < nChar; i++) {
      const o = { id: uid('o'), kind: 'character', name: '角色 ' + (objs.filter(x => x.kind === 'character').length + 1), pos: [+(side.x + (i - (nChar - 1) / 2) * 1.2).toFixed(1), 0, +side.z.toFixed(1)], rotY: 0, scale: 1, color: '#8f9bb3' }
      objs.push(o); added.push(o.name)
    }
    const props = [[/树|森林|树林|公园/, 'tree', '树'], [/桌子|桌|会议桌/, 'table', '桌子'], [/圆柱|柱子/, 'pillar', '柱子'], [/球/, 'sphere', '球体'], [/箱|盒子|立方体|方块/, 'box', '立方体']]
    props.forEach(([re, model, nm]) => {
      if (!re.test(txt)) return
      const o = { id: uid('o'), kind: 'prop', model, name: nm + ' ' + (objs.filter(x => x.kind === 'prop').length + 1), pos: [+(side.x * 1.4 + (objs.length % 3 - 1) * 1.5).toFixed(1), 0, +(side.z + 0.6).toFixed(1)], rotY: 0, scale: 1, color: model === 'tree' ? '#2f7d4d' : '#9aa4b2' }
      objs.push(o); added.push(o.name)
    })
    if (/机位|镜头|特写|全景|中景|近景|环绕|推近|拉远|镜头/.test(txt)) {
      const presets = [
        { name: '机位 ' + (cams.length + 1), pos: [4.6, 2.2, 5.2], target: [0, 1.2, 0], fov: /特写|近景/.test(txt) ? 24 : 35 },
      ]
      if (/环绕|多机位|正反打/.test(txt)) {
        presets.push({ name: '机位 ' + (cams.length + 2), pos: [-4.6, 2.4, 4.6], target: [0, 1.2, 0], fov: 35 })
        presets.push({ name: '机位 ' + (cams.length + 3), pos: [0, 3.4, -6.2], target: [0, 1.2, 0], fov: 35 })
      }
      presets.forEach(c => { cams.push({ id: uid('c'), ...c }); added.push(c.name) })
    }
    const next = { ...sc, env, bg: p.bg, ground: p.ground, key: { ...(sc.key || {}), color: p.key, intensity: p.keyI, az: p.keyAz, el: p.keyEl, castShadow: true }, fill: { color: p.fill, intensity: p.fillI }, rim: { color: p.rim, intensity: p.rimI }, objects: objs, cameras: cams }
    update(next)
    setAgent('')
    setStatus(added.length ? ('Agent 已搭建：' + added.join('、') + ' · 环境 ' + p.label) : ('已切换环境 ' + p.label + '（可补充：角色 / 树 / 箱子 / 机位 / 夜景 等）'))
  }

  useEffect(() => {
    const onKey = (e) => {
      const tg = e.target
      if (tg && tg.closest && tg.closest('input,textarea,select')) return
      if (e.key === 'Delete' || e.key === 'Backspace') { if (sel) { e.preventDefault(); delSel() } }
      else if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'd') { if (sel) { e.preventDefault(); dupSel() } }
      else if (e.key === 'Escape') { setSel(null); setPropOpen(false); setSrcOpen(false); setModelsOpen(false); setTplOpen(false) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  /* ---------------- 渲染 UI ---------------- */
  const selObj = sel && sel.kind === 'object' ? curObjs.find(o => o.id === sel.id) : null
  const selCam = sel && sel.kind === 'camera' ? curCams.find(c => c.id === sel.id) : null
  const ql = q.trim().toLowerCase()
  const visCams = curCams.filter(c => !ql || (c.name || '').toLowerCase().includes(ql))
  const visObjs = curObjs.filter(o => !ql || (o.name || '').toLowerCase().includes(ql))
  const aspectLabel = { '16:9': '16:9', '9:16': '9:16', '1:1': '1:1' }

  return (
    <div className="cxe-d3wrap" onMouseDown={e => e.stopPropagation()}>
      <div className="cxe-d3-top">
        <button className="cxe-d3-close" title="返回画布（自动保存）" onClick={onClose}>‹</button>
        <b className="cxe-d3-title">◈ 3D导演台</b><span className="cxe-d3-beta">Beta</span>
        <div className="cxe-d3-seg">
          <button className={mode === 'static' ? 'on' : ''} onClick={() => setMode('static')}>静态预演</button>
          <button className={mode === 'dynamic' ? 'on' : ''} onClick={() => setMode('dynamic')}>动态预演</button>
        </div>
        <button className={'cxe-d3-btn' + (split ? ' on' : '')} title="左：导演视角 / 右：当前机位" onClick={() => setSplit(v => !v)}>分屏预览 ↗</button>
        <span className="cxe-gp-spacer" />
        <select className="cxe-d3-sel" value={aspect} onChange={e => setAspect(e.target.value)} title="输出镜头画幅">
          {['16:9', '9:16', '1:1'].map(a => <option key={a} value={a}>{aspectLabel[a]}</option>)}
        </select>
        <button className="cxe-d3-btn pri" disabled={busy} onClick={doOutput} title={mode === 'dynamic' ? '按每个机位各输出一张图片节点到画布' : '输出当前机位 / 选中机位的画面到画布'}>{busy ? '输出中…' : (mode === 'dynamic' ? '输出全部机位' : '输出镜头')}</button>
        <button className="cxe-d3-btn" onClick={onClose}>保存并返回</button>
      </div>
      <div className="cxe-d3-main">
        <div className="cxe-d3-tool">
          <button title="添加角色" onClick={() => addObject('character')}><span>◎</span><em>角色</em></button>
          <div className="cxe-d3-tpopwrap">
            <button title="添加道具" className={propOpen ? 'on' : ''} onClick={() => { setPropOpen(v => !v); setSrcOpen(false); setModelsOpen(false); setTplOpen(false) }}><span>▣</span><em>道具</em></button>
            {propOpen && (
              <div className="cxe-d3-pop wide">
                {PROP_GROUPS.map(([g, arr]) => (
                  <div key={g} className="cxe-d3-lib-g">
                    <div className="cxe-d3-lib-t">{g}</div>
                    <div className="cxe-d3-libgrid">{arr.map(k => { const lb = (PROP_MODELS.find(p => p[0] === k) || ['', k])[1]; return <button key={k} onClick={() => { addObject('prop', k); setPropOpen(false) }}>{lb}</button> })}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="cxe-d3-tpopwrap">
            <button title="模型库 / 上传 GLB 模型" className={modelsOpen ? 'on' : ''} onClick={() => { setModelsOpen(v => !v); setPropOpen(false); setSrcOpen(false); setTplOpen(false) }}><span>◈</span><em>模型</em></button>
            {modelsOpen && (
              <div className="cxe-d3-pop wide">
                <button className="cxe-d3-srcup" onClick={() => modelFileRef.current && modelFileRef.current.click()}>⇪ 上传 GLB / GLTF 模型（可带骨骼动画）</button>
                <div className="cxe-d3-lib-t">内置模型库（{PROP_MODELS.length}）</div>
                <div className="cxe-d3-libgrid">
                  {PROP_MODELS.map(([k, lb]) => <button key={k} onClick={() => { addObject('prop', k); setModelsOpen(false) }}>{lb}</button>)}
                </div>
                {recentModels.length > 0 && <div className="cxe-d3-lib-t">最近上传的模型</div>}
                {recentModels.map((m, i) => <button key={i} className="cxe-d3-recent" title={m.url} onClick={() => addModel(m)}><i>◈</i>{m.name}</button>)}
              </div>
            )}
          </div>
          <div className="cxe-d3-tpopwrap">
            <button title="添加图片立牌（画布图片 / 上传）" className={srcOpen ? 'on' : ''} onClick={() => { setSrcOpen(v => !v); setPropOpen(false); setModelsOpen(false); setTplOpen(false) }}><span>▧</span><em>图片</em></button>
            {srcOpen && (
              <div className="cxe-d3-pop wide">
                {(sources || []).length ? <div className="cxe-d3-srcgrid">{(sources || []).map((s, i) => <button key={i} title={s.name} onClick={() => addBillboard(s)}><img src={s.url} alt="" /></button>)}</div> : <div className="cxe-d3-srcempty">画布里还没有图片，可先上传：</div>}
                <button className="cxe-d3-srcup" onClick={() => fileRef.current && fileRef.current.click()}>⇪ 上传本地图片</button>
              </div>
            )}
          </div>
          <div className="cxe-d3-tpopwrap">
            <button title="场景模板（一键搭好场景与机位）" className={tplOpen ? 'on' : ''} onClick={() => { setTplOpen(v => !v); setPropOpen(false); setSrcOpen(false); setModelsOpen(false) }}><span>▤</span><em>模板</em></button>
            {tplOpen && (
              <div className="cxe-d3-pop">
                {SCENE_TEMPLATES.map(([k, lb]) => <button key={k} onClick={() => applyTemplate(k)}>{lb}</button>)}
              </div>
            )}
          </div>
          <button title="在导演视角处添加机位" onClick={() => addCamera()}><span>◉</span><em>机位</em></button>
          <div className="cxe-d3-tsep" />
          <button title="重置导演视角" onClick={() => { const E = engineRef.current; if (E) E.resetView() }}><span>⟲</span><em>视角</em></button>
          <button title="删除选中对象 / 机位" onClick={delSel}><span>✕</span><em>删除</em></button>
          <button title="导演视角操作说明" onClick={() => setHelp(v => !v)}><span>?</span><em>帮助</em></button>
          <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={e => {
            const f = e.target.files && e.target.files[0]; if (!f) return
            const fr = new FileReader(); fr.onload = () => { addBillboard({ url: String(fr.result || ''), name: f.name }); }; fr.readAsDataURL(f)
            e.target.value = ''
          }} />
          <input ref={modelFileRef} type="file" accept=".glb,.gltf,model/gltf-binary,model/gltf+json" style={{ display: 'none' }} onChange={e => {
            const f = e.target.files && e.target.files[0]; if (f) uploadModel(f)
            e.target.value = ''
          }} />
        </div>
        <div className="cxe-d3-view">
          <div className="cxe-d3-mount" ref={mountRef} />
          <div className="cxe-d3-cams">
            <button className={view === 'director' ? 'on' : ''} onClick={() => { setView('director'); setSel(null) }} title="导演视角（WASD 移动 / IJKL 旋转 / 拖拽环绕 / 滚轮缩放）">G 导演视角</button>
            {curCams.map((c, i) => <button key={c.id} className={view === c.id && mode === 'static' ? 'on' : ''} onClick={() => { setView(c.id); setSel({ kind: 'camera', id: c.id }); setTab('prop') }} title={c.name + ' · 点击查看该机位画面'}>{i} {c.name}</button>)}
            <button className="add" onClick={() => addCamera()} title="在导演视角处添加机位">＋</button>
          </div>
          {mode === 'dynamic' && <div className="cxe-d3-dyn">动态预演：{curCams.map(c => c.name).join(' → ')}{curCams.length > 1 ? ' → ' + (curCams[0] ? curCams[0].name : '') : ''}</div>}
          {split && <div className="cxe-d3-splithint"><span>导演视角</span><span>机位画面</span></div>}
          {help && (
            <div className="cxe-d3-help">
              <div className="cxe-d3-help-h"><b>导演视角操作</b><button onClick={() => setHelp(false)}>×</button></div>
              <div className="cxe-d3-help-g">
                <span>W 前进 · S 后退 · A 左移 · D 右移 · Q 下降 · E 上升</span>
                <span>I 上转 · K 下转 · J 左转 · L 右转 · Shift 加速</span>
                <span>鼠标拖拽空白 / 地面：环绕视角；滚轮：推拉距离；点击对象选中，拖拽可在地面移动</span>
              </div>
            </div>
          )}
          <div className="cxe-d3-agent">
            <input value={agent} onChange={e => setAgent(e.target.value)} placeholder="描述场景、角色走位和运镜，Agent 帮你搭建，例如：雨夜街头，两个角色面对面，加三个机位环绕"
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); runAgent() } }} />
            <button disabled={!agent.trim()} onClick={runAgent} title="按描述搭建场景">↑</button>
          </div>
          {status && <div className="cxe-d3-status">{status}</div>}
        </div>
        <div className="cxe-d3-side">
          <div className="cxe-d3-tabs">
            <button className={tab === 'obj' ? 'on' : ''} onClick={() => setTab('obj')}>▤ 对象</button>
            <button className={tab === 'prop' ? 'on' : ''} onClick={() => setTab('prop')}>⚙ 属性</button>
          </div>
          {tab === 'obj' && (
            <div className="cxe-d3-pane">
              <div className="cxe-d3-search"><input placeholder="搜索对象" value={q} onChange={e => setQ(e.target.value)} /></div>
              <div className="cxe-d3-sec"><span>▾ 机位</span><em>{visCams.length}</em></div>
              {visCams.map(c => (
                <div key={c.id} className={'cxe-d3-row' + (sel && sel.kind === 'camera' && sel.id === c.id ? ' on' : '')} onClick={() => { setSel({ kind: 'camera', id: c.id }); setView(c.id); setTab('prop') }}>
                  <i>◉</i><span>{c.name}</span><em>fov {c.fov || 35}</em>
                </div>
              ))}
              <div className="cxe-d3-addrow">
                <button onClick={() => addCamera()}>＋ 在导演视角处添加机位</button>
              </div>
              <div className="cxe-d3-sec"><span>▾ 对象</span><em>{visObjs.length}</em></div>
              {visObjs.length ? visObjs.map(o => (
                <div key={o.id} className={'cxe-d3-row' + (sel && sel.kind === 'object' && sel.id === o.id ? ' on' : '')} onClick={() => { setSel({ kind: 'object', id: o.id }); setTab('prop'); const E = engineRef.current; if (E) E.focusObject(o.id) }}>
                  <i>{o.kind === 'character' ? '◎' : o.kind === 'billboard' ? '▧' : o.kind === 'model' ? '◈' : '▣'}</i><span>{o.name}</span><em>{o.kind === 'prop' ? (PROP_MODELS.find(p => p[0] === o.model) || ['', '道具'])[1] : (o.kind === 'character' ? '角色' : o.kind === 'model' ? '模型' : '图片')}</em>
                </div>
              )) : <div className="cxe-d3-empty">还没有对象。用左侧「角色 / 道具 / 图片」添加，或在下方输入描述让 Agent 搭建。</div>}
            </div>
          )}
          {tab === 'prop' && (
            <div className="cxe-d3-pane">
              {selObj && (
                <>
                  <div className="cxe-d3-sec"><span>选中对象 · {selObj.name}</span></div>
                  <label className="cxe-d3-f"><span>位置 X / Y / Z</span><div className="cxe-d3-xyz">
                    <input type="number" step="0.1" value={Number(selObj.pos?.[0]) || 0} onChange={e => patchPos(0, Number(e.target.value))} />
                    <input type="number" step="0.1" value={Number(selObj.pos?.[1]) || 0} onChange={e => patchPos(1, Number(e.target.value))} />
                    <input type="number" step="0.1" value={Number(selObj.pos?.[2]) || 0} onChange={e => patchPos(2, Number(e.target.value))} />
                  </div></label>
                  <label className="cxe-d3-f"><span>旋转 Y（度）<em>{Math.round(Number(selObj.rotY) || 0)}</em></span><input type="range" min="0" max="360" value={Number(selObj.rotY) || 0} onChange={e => patchSel({ rotY: Number(e.target.value) })} /></label>
                  <label className="cxe-d3-f"><span>缩放<em>{(Number(selObj.scale) || 1).toFixed(2)}×</em></span><input type="range" min="0.3" max="3" step="0.05" value={Number(selObj.scale) || 1} onChange={e => patchSel({ scale: Number(e.target.value) })} /></label>
                  {selObj.kind === 'character' && <label className="cxe-d3-f"><span>动作</span><select value={selObj.anim || 'idle'} onChange={e => patchSel({ anim: e.target.value })}>{CHAR_ANIMS.map(([k, lb]) => <option key={k} value={k}>{lb}</option>)}</select></label>}
                  {selObj.kind === 'model' && (
                    <label className="cxe-d3-f"><span>骨骼动画 / 动作</span>
                      <select value={selObj.anim || ''} onChange={e => patchSel({ anim: e.target.value })}>
                        <option value="">{(glbAnims[selObj.id] || []).length ? '默认动画' : '无动画（或加载中…）'}</option>
                        {(glbAnims[selObj.id] || []).map(nm => <option key={nm} value={nm}>{nm}</option>)}
                      </select>
                    </label>
                  )}
                  {selObj.kind !== 'billboard' && <label className="cxe-d3-f"><span>颜色</span><input type="color" value={selObj.color || '#9aa4b2'} onChange={e => patchSel({ color: e.target.value })} /></label>}
                  {selObj.kind === 'prop' && <label className="cxe-d3-f"><span>造型</span><select value={selObj.model || 'box'} onChange={e => patchSel({ model: e.target.value })}>{PROP_MODELS.map(([k, lb]) => <option key={k} value={k}>{lb}</option>)}</select></label>}
                  <div className="cxe-d3-btns2"><button onClick={dupSel}>⧉ 复制对象</button><button className="cxe-d3-danger" onClick={delSel}>删除</button></div>
                </>
              )}
              {selCam && (
                <>
                  <div className="cxe-d3-sec"><span>选中机位 · {selCam.name}</span></div>
                  <label className="cxe-d3-f"><span>名称</span><input type="text" value={selCam.name || ''} onChange={e => patchSel({ name: e.target.value })} /></label>
                  <label className="cxe-d3-f"><span>机位位置 X / Y / Z</span><div className="cxe-d3-xyz">
                    <input type="number" step="0.1" value={Number(selCam.pos?.[0]) || 0} onChange={e => patchPos(0, Number(e.target.value))} />
                    <input type="number" step="0.1" value={Number(selCam.pos?.[1]) || 0} onChange={e => patchPos(1, Number(e.target.value))} />
                    <input type="number" step="0.1" value={Number(selCam.pos?.[2]) || 0} onChange={e => patchPos(2, Number(e.target.value))} />
                  </div></label>
                  <label className="cxe-d3-f"><span>看点目标 X / Y / Z</span><div className="cxe-d3-xyz">
                    <input type="number" step="0.1" value={Number(selCam.target?.[0]) || 0} onChange={e => patchTarget(0, Number(e.target.value))} />
                    <input type="number" step="0.1" value={Number(selCam.target?.[1]) || 0} onChange={e => patchTarget(1, Number(e.target.value))} />
                    <input type="number" step="0.1" value={Number(selCam.target?.[2]) || 0} onChange={e => patchTarget(2, Number(e.target.value))} />
                  </div></label>
                  <label className="cxe-d3-f"><span>焦段 FOV（视角）<em>{Number(selCam.fov) || 35}°</em></span><input type="range" min="16" max="80" value={Number(selCam.fov) || 35} onChange={e => patchSel({ fov: Number(e.target.value) })} /></label>
                  <div className="cxe-d3-btns2">
                    <button onClick={() => setView(selCam.id)}>查看该机位</button>
                    <button onClick={() => { const E = engineRef.current; if (E) { E.setOrbitFromCamera(selCam); setView('director') } }} title="把导演视角移到该机位">导演视角对齐</button>
                  </div>
                  <div className="cxe-d3-btns2"><button onClick={dupSel}>⧉ 复制机位</button><button className="cxe-d3-danger" onClick={delSel}>删除</button></div>
                </>
              )}
              {!selObj && !selCam && <div className="cxe-d3-empty">在左侧 3D 画面或「对象」列表里选择一个角色 / 道具 / 机位来调整属性。</div>}
              <div className="cxe-d3-env">
                <div className="cxe-d3-sec"><span>▾ 环境与灯光</span></div>
                <label className="cxe-d3-f"><span>环境预设</span>
                  <select value={sc.env || 'studio'} onChange={e => applyPreset(e.target.value)}>
                    {Object.keys(D3_ENV_PRESETS).map(k => <option key={k} value={k}>{D3_ENV_PRESETS[k].label}</option>)}
                  </select>
                </label>
                <div className="cxe-d3-two">
                  <label className="cxe-d3-f"><span>背景颜色</span><input type="color" value={sc.bg || '#171717'} onChange={e => update({ bg: e.target.value })} /></label>
                  <label className="cxe-d3-f"><span>地面颜色</span><input type="color" value={sc.ground || '#242424'} onChange={e => update({ ground: e.target.value })} /></label>
                </div>
                <label className="cxe-d3-f row"><span>显示地面</span><input type="checkbox" checked={sc.showGround !== false} onChange={e => update({ showGround: e.target.checked })} /></label>
                <label className="cxe-d3-f"><span>地面不透明度<em>{Number(sc.groundOpacity) || 0}%</em></span><input type="range" min="0" max="100" value={Number(sc.groundOpacity) || 0} onChange={e => update({ groundOpacity: Number(e.target.value) })} /></label>
                <label className="cxe-d3-f"><span>曝光<em>{Number(sc.exposure || 1).toFixed(2)}</em></span><input type="range" min="0.4" max="2.2" step="0.01" value={Number(sc.exposure) || 1} onChange={e => update({ exposure: Number(e.target.value) })} /></label>
                <label className="cxe-d3-f row"><span>显示网格</span><input type="checkbox" checked={sc.showGrid !== false} onChange={e => update({ showGrid: e.target.checked })} /></label>
                <div className="cxe-d3-lights">
                  <div className="cxe-d3-lt">主光</div>
                  <div className="cxe-d3-two">
                    <label className="cxe-d3-f"><span>灯光颜色</span><input type="color" value={sc.key?.color || '#ffffff'} onChange={e => update(s => ({ ...s, key: { ...(s.key || {}), color: e.target.value } }))} /></label>
                    <label className="cxe-d3-f"><span>强度<em>{Number(sc.key?.intensity || 0).toFixed(1)}</em></span><input type="range" min="0" max="8" step="0.1" value={Number(sc.key?.intensity) || 0} onChange={e => update(s => ({ ...s, key: { ...(s.key || {}), intensity: Number(e.target.value) } }))} /></label>
                  </div>
                  <div className="cxe-d3-two">
                    <label className="cxe-d3-f"><span>水平角度<em>{Number(sc.key?.az) || 0}°</em></span><input type="range" min="-180" max="180" value={Number(sc.key?.az) || 0} onChange={e => update(s => ({ ...s, key: { ...(s.key || {}), az: Number(e.target.value) } }))} /></label>
                    <label className="cxe-d3-f"><span>仰角<em>{Number(sc.key?.el) || 0}°</em></span><input type="range" min="5" max="90" value={Number(sc.key?.el) || 45} onChange={e => update(s => ({ ...s, key: { ...(s.key || {}), el: Number(e.target.value) } }))} /></label>
                  </div>
                  <label className="cxe-d3-f row"><span>阴影</span><input type="checkbox" checked={sc.key?.castShadow !== false} onChange={e => update(s => ({ ...s, key: { ...(s.key || {}), castShadow: e.target.checked } }))} /></label>
                </div>
                <div className="cxe-d3-lights">
                  <div className="cxe-d3-lt">补光</div>
                  <div className="cxe-d3-two">
                    <label className="cxe-d3-f"><span>灯光颜色</span><input type="color" value={sc.fill?.color || '#ffffff'} onChange={e => update(s => ({ ...s, fill: { ...(s.fill || {}), color: e.target.value } }))} /></label>
                    <label className="cxe-d3-f"><span>强度<em>{Number(sc.fill?.intensity || 0).toFixed(1)}</em></span><input type="range" min="0" max="6" step="0.1" value={Number(sc.fill?.intensity) || 0} onChange={e => update(s => ({ ...s, fill: { ...(s.fill || {}), intensity: Number(e.target.value) } }))} /></label>
                  </div>
                </div>
                <div className="cxe-d3-lights">
                  <div className="cxe-d3-lt">轮廓光</div>
                  <div className="cxe-d3-two">
                    <label className="cxe-d3-f"><span>灯光颜色</span><input type="color" value={sc.rim?.color || '#ffffff'} onChange={e => update(s => ({ ...s, rim: { ...(s.rim || {}), color: e.target.value } }))} /></label>
                    <label className="cxe-d3-f"><span>强度<em>{Number(sc.rim?.intensity || 0).toFixed(1)}</em></span><input type="range" min="0" max="6" step="0.1" value={Number(sc.rim?.intensity) || 0} onChange={e => update(s => ({ ...s, rim: { ...(s.rim || {}), intensity: Number(e.target.value) } }))} /></label>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
