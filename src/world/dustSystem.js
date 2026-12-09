import * as THREE from 'three';

const POOL_SIZE = 72;

export class DustParticleSystem {
  constructor(scene) {
    const geo = new THREE.DodecahedronGeometry(0.18, 0);
    const mat = new THREE.MeshStandardMaterial({ color: '#c8b59b', roughness: 0.9, transparent: true, opacity: 0.75 });
    this.mesh = new THREE.InstancedMesh(geo, mat, POOL_SIZE);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);

    this.particles = [];
    this.cursor = 0;
    this._dummy = new THREE.Object3D();
    this._tmpColor = new THREE.Color();
    for (let i = 0; i < POOL_SIZE; i++) {
      this.particles.push({ active: false, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 0.5, scale: 1 });
      this._dummy.scale.set(0, 0, 0);
      this._dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this._dummy.matrix);
      this.mesh.setColorAt(i, this._tmpColor.set('#c8b59b'));
    }
  }

  emit(x, y, z, vx, vy, vz, colorHex = '#c8b59b', scale = 1.0, life = 0.45) {
    const p = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % POOL_SIZE;
    p.active = true;
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.life = life;
    p.maxLife = life;
    p.scale = scale;
    this.mesh.setColorAt(this.cursor === 0 ? POOL_SIZE - 1 : this.cursor - 1, this._tmpColor.set(colorHex));
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  update(dt) {
    let anyDirty = false;
    for (let i = 0; i < POOL_SIZE; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      anyDirty = true;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        this._dummy.scale.set(0, 0, 0);
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.vy += 1.2 * dt;
        const u = p.life / p.maxLife;
        const s = p.scale * (0.5 + (1 - u) * 1.1) * Math.min(1, u * 2.5);
        this._dummy.position.set(p.x, p.y, p.z);
        this._dummy.scale.set(s, s, s);
      }
      this._dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this._dummy.matrix);
    }
    if (anyDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
