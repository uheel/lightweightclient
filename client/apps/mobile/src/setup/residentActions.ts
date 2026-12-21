import { api } from "@radar/core/runtime";
import type { Radar } from "@radar/setup/api/device";
import {
  checkIn,
  checkOut,
  createMember,
  findMemberByPhone,
  getAllBeds,
  type Bed,
} from "@radar/setup/api/member";
import type { BedRow } from "@radar/setup/api/space";

type Owner = { memberId: string; realName: string };

function todayDate(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 尽量单楼层快速查询该床位当前入住的 memberId，缺失 buildingId/floorId 时兜底查全量 */
async function resolveBedMemberId(bed: BedRow, fallbackMemberId?: string): Promise<string> {
  if (bed.buildingId && bed.floorId) {
    const list =
      (
        await api.get<Omit<Bed, "building" | "floor">[]>("/api/bed/options-with-floor", {
          params: { buildingId: bed.buildingId, floorId: bed.floorId },
        })
      ).data ?? [];
    const hit = list.find((b) => b.bedId === bed.id);
    if (hit?.memberId) return hit.memberId;
  }
  const all = await getAllBeds();
  const hit = all.find((b) => b.bedId === bed.id);
  if (hit?.memberId) return hit.memberId;
  if (fallbackMemberId) return fallbackMemberId;
  throw new Error("未查询到该床位对应的长者 ID，请刷新后重试");
}

/** 解绑房间雷达上挂着的指定长者（与运维端 deviceSync 一致） */
async function unbindMemberFromDevices(deviceIds: string[], memberId: string) {
  await Promise.all(
    deviceIds.map(async (deviceId) => {
      try {
        const owners =
          (await api.get<Owner[]>("/api/device-position/v2/device-members", { params: { deviceId } })).data ?? [];
        if (owners.some((o) => o.memberId === memberId)) {
          await api.post("/api/device/unbind", { deviceId, memberId });
        }
      } catch {
        /* 单台设备解绑失败不阻塞退住流程 */
      }
    }),
  );
}

/** 把房间雷达关联到新入住长者 */
async function bindMemberToDevices(deviceIds: string[], memberId: string) {
  await Promise.all(
    deviceIds.map(async (deviceId) => {
      try {
        await api.post("/api/device/bind", { deviceId, memberId });
      } catch {
        /* 次要设备关联失败不阻塞换人流程 */
      }
    }),
  );
}

function collectRoomDeviceIds(roomId: string, radars: Radar[], currentDevice?: Radar): string[] {
  const set = new Set<string>();
  if (currentDevice?.id) set.add(currentDevice.id);
  for (const r of radars) {
    if (r.roomId === roomId && !r.isDisabled) set.add(r.id);
  }
  return Array.from(set);
}

/** 办理房间内已入住长者退住，并同步解绑该房雷达上的旧长者关联 */
export async function checkOutRoomResident(opts: {
  bed: BedRow;
  radars: Radar[];
  currentDevice?: Radar;
  reason: number;
  description?: string;
}): Promise<{ memberId: string; realName: string }> {
  const memberId = await resolveBedMemberId(opts.bed, opts.currentDevice?.memberId);
  const realName = opts.bed.realName || opts.currentDevice?.realName || "原长者";
  await checkOut(memberId, opts.reason, opts.description?.trim() || undefined);
  const deviceIds = collectRoomDeviceIds(opts.bed.roomId, opts.radars, opts.currentDevice);
  await unbindMemberFromDevices(deviceIds, memberId);
  return { memberId, realName };
}

/** 安全更换房间长者：先退住解绑原长者 → 查/建新长者 → 入住原床位 → 重绑雷达 */
export async function replaceRoomResident(opts: {
  bed: BedRow;
  radars: Radar[];
  currentDevice?: Radar;
  reason: number;
  description?: string;
  newName: string;
  newPhone: string;
}): Promise<{ oldName: string; newMemberId: string; newName: string }> {
  const realName = opts.newName.trim();
  const phone = opts.newPhone.trim().replace(/[\s-]/g, "");
  if (!realName) throw new Error("请输入新长者姓名");
  if (!/^1[3-9]\d{9}$/.test(phone)) throw new Error("请输入有效的 11 位手机号");

  const { realName: oldName } = await checkOutRoomResident({
    bed: opts.bed,
    radars: opts.radars,
    currentDevice: opts.currentDevice,
    reason: opts.reason,
    description: opts.description?.trim() || `更换为「${realName}」`,
  });

  const existing = await findMemberByPhone(phone);
  const newMemberId =
    existing?.memberId ??
    (await createMember({ realName, phoneNumber: phone })) ??
    "";
  if (!newMemberId) throw new Error("新长者建档失败，原长者已退住，请手动重新办理入住");

  await checkIn(newMemberId, opts.bed.id, todayDate());
  const deviceIds = collectRoomDeviceIds(opts.bed.roomId, opts.radars, opts.currentDevice);
  await bindMemberToDevices(deviceIds, newMemberId);
  return { oldName, newMemberId, newName: existing?.realName || realName };
}
