import * as THREE from 'three';

const SKID_POOL_SIZE = 420;

/**
 * Pooled InstancedMesh tire skid mark decals with procedural dual-ribbed off-road
 * tread pattern and soft edge feathering (zero heap allocations or z-fighting).
 */
export class SkidMarkSystem {
  constructor(scene) {
    this.scene = scene;
    this.geo = new THREE.PlaneGeometry(0.36, 0.82);
    this.geo.rotateX(-Math.PI * 0.5);

    this.tex = this._createTreadTexture();
    this.mat = new THREE.MeshBasicMaterial({
      map: this.tex,
      color: '#ffffff',
      transparent: true,
      opacity: 0.78,
      alphaTest: 0.02,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, SKID_POOL_SIZE);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);

    this.cursor = 0;
    this._dirty = false;
    this._colorDirty = false;
    this._dummy = new THREE.Object3D();
    this._tmpColor = new THREE.Color('#ffffff');
    this._normal = new THREE.Vector3(0, 1, 0);
    this._fwd = new THREE.Vector3(0, 0, 1);
    this._right = new THREE.Vector3(1, 0, 0);
    this._rotMat = new THREE.Matrix4();

    this.reset();
  }

  _createTreadTexture() {
    if (typeof document === 'undefined' || !document.createElement) {
      const dt = new THREE.DataTexture(new Uint8Array([45, 30, 18, 220]), 1, 1);
      dt.needsUpdate = true;
      return dt;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, 128, 128);

      // Compressed dark soil base ribbon with soft left/right & top/bottom fade
      const hGrad = ctx.createLinearGradient(0, 0, 128, 0);
      hGrad.addColorStop(0.0, 'rgba(48, 32, 20, 0)');
      hGrad.addColorStop(0.16, 'rgba(48, 32, 20, 0.72)');
      hGrad.addColorStop(0.50, 'rgba(62, 42, 26, 0.42)');
      hGrad.addColorStop(0.84, 'rgba(48, 32, 20, 0.72)');
      hGrad.addColorStop(1.0, 'rgba(48, 32, 20, 0)');
      ctx.fillStyle = hGrad;
      ctx.fillRect(0, 0, 128, 128);

      // Dual-ribbed knobby mud tire lug imprints left & right
      ctx.fillStyle = 'rgba(26, 17, 10, 0.90)';
      for (let y = 4; y < 124; y += 16) {
        ctx.fillRect(16, y, 36, 10);
        ctx.fillRect(76, y + 8, 36, 10);
      }

      // Vertical edge feathering so stamps stitch cleanly without seams
      ctx.globalCompositeOperation = 'destination-in';
      const vGrad = ctx.createLinearGradient(0, 0, 0, 128);
      vGrad.addColorStop(0.0, 'rgba(0,0,0,0.0)');
      vGrad.addColorStop(0.20, 'rgba(0,0,0,1.0)');
      vGrad.addColorStop(0.80, 'rgba(0,0,0,1.0)');
      vGrad.addColorStop(1.0, 'rgba(0,0,0,0.0)');
      ctx.fillStyle = vGrad;
      ctx.fillRect(0, 0, 128, 128);
      ctx.globalCompositeOperation = 'source-over';
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  reset() {
    this.cursor = 0;
    this._dummy.position.set(0, -999, 0);
    this._dummy.scale.set(0, 0, 0);
    this._dummy.updateMatrix();
    this._tmpColor.set('#ffffff');
    for (let i = 0; i < SKID_POOL_SIZE; i++) {
      this.mesh.setMatrixAt(i, this._dummy.matrix);
      this.mesh.setColorAt(i, this._tmpColor);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this._dirty = false;
    this._colorDirty = false;
  }

  stamp(x, y, z, yaw, normalX, normalY, normalZ, widthScale = 1.0, lenScale = 1.0, tintHex = '#ffffff') {
    this._normal.set(normalX, Math.max(0.2, normalY), normalZ).normalize();
    this._fwd.set(Math.sin(yaw), 0, Math.cos(yaw));
    const dot = this._fwd.dot(this._normal);
    this._fwd.addScaledVector(this._normal, -dot);
    if (this._fwd.lengthSq() < 1e-4) {
      this._fwd.set(0, 0, 1);
    } else {
      this._fwd.normalize();
    }
    this._right.crossVectors(this._normal, this._fwd).normalize();
    this._fwd.crossVectors(this._right, this._normal).normalize();

    this._rotMat.makeBasis(this._right, this._normal, this._fwd);
    this._dummy.quaternion.setFromRotationMatrix(this._rotMat);
    this._dummy.position.set(x + this._normal.x * 0.04, y + this._normal.y * 0.04, z + this._normal.z * 0.04);
    this._dummy.scale.set(widthScale, 1, lenScale);
    this._dummy.updateMatrix();

    this.mesh.setMatrixAt(this.cursor, this._dummy.matrix);
    this.mesh.setColorAt(this.cursor, this._tmpColor.set(tintHex));
    this.cursor = (this.cursor + 1) % SKID_POOL_SIZE;
    this._dirty = true;
    this._colorDirty = true;
  }

  flush() {
    if (this._dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this._dirty = false;
    }
    if (this._colorDirty && this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
      this._colorDirty = false;
    }
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mat.dispose();
    this.tex.dispose();
  }
}
