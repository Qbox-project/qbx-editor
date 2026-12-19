export type Vec3 = [number, number, number];
export type CameraAngle = 'perspective' | 'front' | 'right' | 'back' | 'left' | 'top';
const angles: Record<Exclude<CameraAngle, 'perspective'>, [number, number]> = {
    front: [Math.PI / 2, 0], right: [0, 0], back: [-Math.PI / 2, 0], left: [Math.PI, 0], top: [-Math.PI / 2, Math.PI / 2],
};

/** Shared Z-up camera. Fitting projects the bounds or sampled pose at the chosen angle, using both
 * dimensions of the viewport. Keep fitting on resize until the user moves the camera. */
export class PreviewCamera {
    private points: readonly Vec3[] = [];
    private center: Vec3 = [0, 0, 0];
    private initial: [number, number] = [-2.15, 0.45];
    private azimuth = this.initial[0];
    private elevation = this.initial[1];
    private automatic = true;
    private aspect = 1;
    target: Vec3 = [0, 0, 0];
    distance = 4;
    constructor(readonly field: number) {}

    get direction(): Vec3 {
        const horizontal = Math.cos(this.elevation);
        return [horizontal * Math.cos(this.azimuth), horizontal * Math.sin(this.azimuth), Math.sin(this.elevation)];
    }
    get right(): Vec3 { return [-Math.sin(this.azimuth), Math.cos(this.azimuth), 0]; }
    get up(): Vec3 { return [-Math.sin(this.elevation) * Math.cos(this.azimuth), -Math.sin(this.elevation) * Math.sin(this.azimuth), Math.cos(this.elevation)]; }
    get eye(): Vec3 {
        const [x, y, z] = this.direction;
        return [this.target[0] + x * this.distance, this.target[1] + y * this.distance, this.target[2] + z * this.distance];
    }
    frame(min: Vec3, max: Vec3, initial: [number, number], points?: readonly Vec3[]): void {
        this.center = min.map((value, axis) => (value + max[axis]) / 2) as Vec3;
        this.points = points ?? Array.from({ length: 8 }, (_, corner): Vec3 => [
            corner & 1 ? max[0] : min[0], corner & 2 ? max[1] : min[1], corner & 4 ? max[2] : min[2],
        ]);
        this.initial = initial;
        this.reset();
    }
    reset(angle: CameraAngle = 'perspective'): void {
        [this.azimuth, this.elevation] = angle === 'perspective' ? this.initial : angles[angle];
        this.target = [...this.center];
        this.automatic = true; this.fit();
    }
    resize(width: number, height: number): void {
        if (width <= 0 || height <= 0 || this.aspect === width / height) { return; }
        this.aspect = width / height;
        if (this.automatic) { this.fit(); }
    }
    private fit(): void {
        const eye = this.direction, right = this.right, up = this.up, scale = 1.16 / Math.tan(this.field / 2);
        this.distance = this.points.length ? 0.01 : 4;
        for (const point of this.points) {
            const x = point[0] - this.target[0], y = point[1] - this.target[1], z = point[2] - this.target[2];
            const project = (v: Vec3): number => x * v[0] + y * v[1] + z * v[2];
            this.distance = Math.max(this.distance, project(eye) + scale * Math.max(Math.abs(project(up)), Math.abs(project(right)) / this.aspect));
        }
    }
    orbit(dx: number, dy: number): void {
        this.automatic = false;
        this.azimuth -= dx * 0.008;
        this.elevation = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, this.elevation + dy * 0.008));
    }
    pan(dx: number, dy: number, height: number): void {
        this.automatic = false;
        const right = this.right, up = this.up, scale = this.distance * 2 * Math.tan(this.field / 2) / Math.max(height, 1);
        for (let axis = 0; axis < 3; axis++) { this.target[axis] += (up[axis] * dy - right[axis] * dx) * scale; }
    }
    zoom(factor: number): void { this.automatic = false; this.distance = Math.max(1e-3, Math.min(1e6, this.distance * factor)); }
}
