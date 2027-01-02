import { useEffect, useMemo, useState } from "react";
import { App, Form, Input, Modal, Select } from "antd";
import {
  PROJECT_STAGE_META,
  saveDeliveryProject,
  type DeliveryOrgIndex,
  type DeliveryProject,
  type ProjectStage,
} from "@radar/setup/api/delivery";
import type { Building, Floor } from "@radar/setup/api/space";

const STAGE_OPTIONS: { value: ProjectStage; label: string }[] = (
  ["survey", "installing", "point_accepting", "accepted"] as const
).map((k) => ({ value: k, label: PROJECT_STAGE_META[k].label }));

interface FormValues {
  name: string;
  stage: ProjectStage;
  buildingIds?: string[];
  floorIds?: string[];
  contactName?: string;
  contactPhone?: string;
  address?: string;
  remarks?: string;
}

export function ProjectFormModal({
  open,
  project,
  spaces,
  onClose,
  onSaved,
}: {
  open: boolean;
  project?: DeliveryProject;
  spaces: { buildings: Building[]; floors: Floor[] };
  onClose: () => void;
  onSaved: (project: DeliveryProject, index: DeliveryOrgIndex) => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [saving, setSaving] = useState(false);
  const selectedBuildings = Form.useWatch("buildingIds", form);

  const buildingOptions = useMemo(
    () => spaces.buildings.map((b) => ({ value: b.id, label: b.buildingName })),
    [spaces.buildings],
  );

  const floorOptions = useMemo(() => {
    const bMap = new Map(spaces.buildings.map((b) => [b.id, b.buildingName]));
    const filterSet = selectedBuildings?.length ? new Set(selectedBuildings) : null;
    return spaces.floors
      .filter((f) => !filterSet || (f.buildingId && filterSet.has(f.buildingId)))
      .map((f) => ({
        value: f.id,
        label: f.buildingId && bMap.has(f.buildingId) ? `${bMap.get(f.buildingId)} · ${f.floorName}` : f.floorName,
      }));
  }, [spaces.buildings, spaces.floors, selectedBuildings]);

  useEffect(() => {
    if (!open) return;
    if (project) {
      form.setFieldsValue({
        name: project.name,
        stage: project.stage,
        buildingIds: project.buildingIds ?? [],
        floorIds: project.floorIds ?? [],
        contactName: project.contactName ?? "",
        contactPhone: project.contactPhone ?? "",
        address: project.address ?? "",
        remarks: project.remarks ?? "",
      });
    } else {
      form.resetFields();
      form.setFieldsValue({ stage: "survey", buildingIds: [], floorIds: [] });
    }
  }, [open, project, form]);

  // 变更楼栋时剔除不属于当前楼栋的已选楼层
  useEffect(() => {
    if (!open || !selectedBuildings?.length) return;
    const validFloors = new Set(floorOptions.map((o) => o.value));
    const curFloors = form.getFieldValue("floorIds") as string[] | undefined;
    if (curFloors?.some((fid) => !validFloors.has(fid))) {
      form.setFieldValue(
        "floorIds",
        curFloors.filter((fid) => validFloors.has(fid)),
      );
    }
  }, [open, selectedBuildings, floorOptions, form]);

  async function submit() {
    let vals: FormValues;
    try {
      vals = await form.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    try {
      const { project: saved, index } = await saveDeliveryProject({
        ...(project ? { id: project.id, code: project.code, createdAt: project.createdAt, createdBy: project.createdBy } : {}),
        name: vals.name.trim(),
        stage: vals.stage,
        buildingIds: vals.buildingIds?.length ? vals.buildingIds : undefined,
        floorIds: vals.floorIds?.length ? vals.floorIds : undefined,
        contactName: vals.contactName?.trim() || undefined,
        contactPhone: vals.contactPhone?.trim() || undefined,
        address: vals.address?.trim() || undefined,
        remarks: vals.remarks?.trim() || undefined,
      });
      message.success(project ? "项目信息已更新" : "已新建实施项目");
      onSaved(saved, index);
    } catch (e) {
      message.error(`保存项目失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      title={project ? `编辑项目（${project.code}）` : "新建实施项目"}
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      onOk={submit}
      onCancel={onClose}
      width={540}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" style={{ marginTop: 12 }}>
        <Form.Item name="name" label="项目名称" rules={[{ required: true, message: "请输入项目名称" }]}>
          <Input placeholder="例如：一期住院楼雷达实施项目" maxLength={60} />
        </Form.Item>
        <Form.Item name="stage" label="当前阶段" rules={[{ required: true }]}>
          <Select options={STAGE_OPTIONS} />
        </Form.Item>
        <Form.Item name="buildingIds" label="覆盖楼栋" extra="留空表示覆盖当前机构全部楼栋">
          <Select mode="multiple" allowClear placeholder="全机构" options={buildingOptions} optionFilterProp="label" />
        </Form.Item>
        <Form.Item name="floorIds" label="限定楼层" extra="留空表示覆盖所选楼栋的全部楼层">
          <Select mode="multiple" allowClear placeholder="所选楼栋全部楼层" options={floorOptions} optionFilterProp="label" />
        </Form.Item>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <Form.Item name="contactName" label="客户联系人">
            <Input placeholder="姓名" maxLength={30} />
          </Form.Item>
          <Form.Item name="contactPhone" label="联系电话">
            <Input placeholder="手机号或座机" maxLength={30} />
          </Form.Item>
        </div>
        <Form.Item name="address" label="项目地址">
          <Input placeholder="可选" maxLength={120} />
        </Form.Item>
        <Form.Item name="remarks" label="备注">
          <Input.TextArea rows={2} placeholder="交付范围说明或实施注意事项" maxLength={300} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
