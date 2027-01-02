import { useEffect, useRef, useState } from "react";
import { App, Button } from "antd";
import { ArrowLeftOutlined, DownloadOutlined, PrinterOutlined } from "@ant-design/icons";
import type {
  DeliveryCheckItem,
  FieldSurveyRecord,
  PointAcceptanceRecord,
  ProjectAcceptanceRecord,
  TaggedPhoto,
} from "@radar/setup/api/delivery";
import { ossFileUrl } from "@radar/setup/api/oss";
import { reportToPdf } from "../gait/pdf";
import { saveBlob } from "../members/xlsx";
import {
  deliveryConclusionTag,
  formatDateTime,
  formatMountLayout,
  formatPlace,
  formatRoomDimensions,
  mountSurfaceLabel,
  mountTypeLabel,
  networkLabel,
  photoCategoryLabel,
  powerLabel,
  riskLabel,
  sanitizeFileName,
  sceneLabel,
  signalLabel,
  surveyConclusionTag,
} from "./labels";
import { fetchOssDataUrl } from "./store";

export type DeliveryReportDoc =
  | { kind: "survey"; record: FieldSurveyRecord; projectName?: string }
  | { kind: "point"; record: PointAcceptanceRecord; projectName?: string }
  | { kind: "project"; record: ProjectAcceptanceRecord };

function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * 实施交付正式 A4 归档报告视图：
 * - 纸面宽度固定 794px（与 gait/pdf.ts 一致），支持系统矢量打印与一键下载多页 PDF；
 * - 下载 PDF 前经 Rust/代理将全部 OSS 照片与双签内联为 Data URL，解决桌面 WebView 跨域截屏空白问题。
 */
export function DeliveryReportView({
  doc,
  onBack,
}: {
  doc: DeliveryReportDoc;
  onBack: () => void;
}) {
  const { message } = App.useApp();
  const paperRef = useRef<HTMLElement>(null);
  const [savingPdf, setSavingPdf] = useState(false);

  useEffect(() => {
    const onAfterPrint = () => document.body.classList.remove("dlv-printing");
    window.addEventListener("afterprint", onAfterPrint);
    return () => {
      window.removeEventListener("afterprint", onAfterPrint);
      document.body.classList.remove("dlv-printing");
    };
  }, []);

  function handlePrint() {
    document.body.classList.add("dlv-printing");
    window.print();
  }

  async function handleDownloadPdf() {
    const el = paperRef.current;
    if (!el) return;
    setSavingPdf(true);
    const imgs = [...el.querySelectorAll<HTMLImageElement>("img[data-oss-id]")];
    const originals = new Map<HTMLImageElement, string>();
    try {
      const uniqueIds = [...new Set(imgs.map((img) => img.dataset.ossId!).filter(Boolean))];
      const dataUrlMap = new Map<string, string>();
      await Promise.all(
        uniqueIds.map(async (fid) => {
          try {
            const w = imgs.find((i) => i.dataset.ossId === fid)?.dataset.ossW;
            const url = await fetchOssDataUrl(fid, w ? Number(w) : undefined);
            dataUrlMap.set(fid, url);
          } catch {
            /* 单张图片读取失败不阻断整体报告导出 */
          }
        }),
      );

      for (const img of imgs) {
        const fid = img.dataset.ossId;
        const dataUrl = fid ? dataUrlMap.get(fid) : undefined;
        if (!dataUrl) continue;
        originals.set(img, img.src);
        img.src = dataUrl;
      }
      await Promise.all(
        imgs.map((img) =>
          img.decode
            ? img.decode().catch(() => {})
            : Promise.resolve(),
        ),
      );

      const archiveNo =
        doc.kind === "survey" ? doc.record.recordNo : doc.record.reportNo;
      const footer = `档案编号 ${archiveNo}　${doc.record.orgName || ""}`;
      const pdfBytes = await reportToPdf(el, footer);
      const baseName =
        doc.kind === "survey"
          ? `${doc.record.roomName}-${doc.record.recordNo}-现场勘察报告`
          : doc.kind === "point"
            ? `${doc.record.roomName || doc.record.sn}-${doc.record.reportNo}-点位验收报告`
            : `${doc.record.projectName}-${doc.record.reportNo}-项目总验收报告`;
      saveBlob(new Blob([pdfBytes as BlobPart], { type: "application/pdf" }), `${sanitizeFileName(baseName)}.pdf`);
      message.success("已开始下载 PDF 报告");
    } catch (e) {
      message.error(`生成 PDF 失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      for (const [img, src] of originals) img.src = src;
      setSavingPdf(false);
    }
  }

  return (
    <div className="dlv-report-page">
      <div className="dlv-report-bar">
        <Button icon={<ArrowLeftOutlined />} onClick={onBack}>
          返回
        </Button>
        <span className="muted small">
          {doc.kind === "survey"
            ? `现场勘察报告 · ${doc.record.recordNo}`
            : doc.kind === "point"
              ? `点位验收报告 · ${doc.record.reportNo}`
              : `项目总验收报告 · ${doc.record.reportNo}`}
        </span>
        <span style={{ flex: 1 }} />
        <Button icon={<PrinterOutlined />} onClick={handlePrint} title="调用系统打印或另存为矢量 PDF">
          打印
        </Button>
        <Button type="primary" icon={<DownloadOutlined />} loading={savingPdf} onClick={handleDownloadPdf}>
          下载 PDF
        </Button>
      </div>
      <div className="dlv-report-scroll">
        <article className="dlv-paper" ref={paperRef}>
          {doc.kind === "survey" ? (
            <SurveyPaper rec={doc.record} projectName={doc.projectName} />
          ) : doc.kind === "point" ? (
            <PointPaper rec={doc.record} projectName={doc.projectName} />
          ) : (
            <ProjectAcceptancePaper rec={doc.record} />
          )}
        </article>
      </div>
    </div>
  );
}

function SurveyPaper({ rec, projectName }: { rec: FieldSurveyRecord; projectName?: string }) {
  const c = surveyConclusionTag(rec.conclusion);
  const badgeCls = c.color === "success" ? "ok" : c.color === "warning" ? "warn" : "err";
  return (
    <>
      <header className="dlv-paper-hero" data-pdf-block>
        <div className="dlv-paper-hero-top">
          <div>
            <h1>现场实施勘察报告</h1>
            <p>{[rec.orgName, projectName].filter(Boolean).join(" · ") || "实施交付档案"}</p>
          </div>
          <dl className="dlv-paper-hero-meta">
            <dt>档案编号</dt>
            <dd>{rec.recordNo}</dd>
            <dt>勘察时间</dt>
            <dd>{formatDateTime(rec.surveyedAt)}</dd>
          </dl>
        </div>
        <div className="dlv-paper-verdict">
          <span>空间位置：{formatPlace(rec)}（{sceneLabel(rec.scenePreset)}）</span>
          <span className={`dlv-paper-badge ${badgeCls}`}>{c.label}</span>
        </div>
      </header>

      <section className="dlv-paper-sec" data-pdf-block>
        <h2>空间与实施条件</h2>
        <table className="dlv-paper-grid">
          <tbody>
            <tr>
              <th>所属机构</th>
              <td>{rec.orgName || "—"}</td>
              <th>空间位置</th>
              <td>{formatPlace(rec)}</td>
            </tr>
            <tr>
              <th>空间场景</th>
              <td>{sceneLabel(rec.scenePreset)}</td>
              <th>房间尺寸</th>
              <td>{formatRoomDimensions(rec.roomWidthM, rec.roomLongM, rec.ceilingHeightM)}</td>
            </tr>
            <tr>
              <th>推荐安装</th>
              <td>
                {mountTypeLabel(rec.mountType)}
                {rec.recommendedMountHeightM != null ? ` · ${rec.recommendedMountHeightM}m` : ""}
              </td>
              <th>安装面材质</th>
              <td>{mountSurfaceLabel(rec.mountSurface)}</td>
            </tr>
            <tr>
              <th>供电条件</th>
              <td>
                {powerLabel(rec.powerCondition)}
                {rec.powerDistanceM != null ? `（约 ${rec.powerDistanceM}m）` : ""}
              </td>
              <th>网络与信号</th>
              <td>
                {networkLabel(rec.networkType)} · {signalLabel(rec.signalQuality)}
                {rec.wifiSsid ? `（${rec.wifiSsid}）` : ""}
              </td>
            </tr>
            <tr>
              <th>干扰风险</th>
              <td colSpan={3}>
                {rec.interferenceRisks.length ? rec.interferenceRisks.map(riskLabel).join("、") : "未发现明显干扰源"}
              </td>
            </tr>
            {rec.rectificationNote && (
              <tr>
                <th>整改要求</th>
                <td colSpan={3}>{rec.rectificationNote}</td>
              </tr>
            )}
            {rec.remarks && (
              <tr>
                <th>补充说明</th>
                <td colSpan={3}>{rec.remarks}</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      <PaperChecklist items={rec.checklist} />
      <PaperPhotoPages kind="survey" photos={rec.photos} />
      <PaperSignatures
        left={{ label: "勘察人员签字", name: rec.surveyorName, fileId: rec.surveyorSignatureFileId }}
        right={{ label: "客户确认签字", name: rec.customerName, fileId: rec.customerSignatureFileId }}
      />
      <footer className="dlv-paper-foot" data-pdf-skip>
        现场实施勘察归档文件 · {rec.recordNo}
      </footer>
    </>
  );
}

function PointPaper({ rec, projectName }: { rec: PointAcceptanceRecord; projectName?: string }) {
  const c = deliveryConclusionTag(rec.result);
  const badgeCls = c.color === "success" ? "ok" : c.color === "warning" ? "warn" : "err";
  return (
    <>
      <header className="dlv-paper-hero" data-pdf-block>
        <div className="dlv-paper-hero-top">
          <div>
            <h1>点位安装验收报告</h1>
            <p>{[rec.orgName, projectName].filter(Boolean).join(" · ") || "实施交付档案"}</p>
          </div>
          <dl className="dlv-paper-hero-meta">
            <dt>验收单号</dt>
            <dd>{rec.reportNo}</dd>
            <dt>验收时间</dt>
            <dd>{formatDateTime(rec.acceptedAt)}</dd>
          </dl>
        </div>
        <div className="dlv-paper-verdict">
          <span>
            点位：{formatPlace(rec)} · SN {rec.sn}
          </span>
          <span className={`dlv-paper-badge ${badgeCls}`}>{c.label}</span>
        </div>
      </header>

      <section className="dlv-paper-sec" data-pdf-block>
        <h2>设备与安装快照</h2>
        <table className="dlv-paper-grid">
          <tbody>
            <tr>
              <th>所属机构</th>
              <td>{rec.orgName || "—"}</td>
              <th>安装位置</th>
              <td>{formatPlace(rec)}</td>
            </tr>
            <tr>
              <th>雷达 SN</th>
              <td>{rec.sn}</td>
              <th>设备名称</th>
              <td>{rec.deviceName || "—"}</td>
            </tr>
            <tr>
              <th>固件版本</th>
              <td>{rec.firmwareVersion || "—"}</td>
              <th>验收时在线</th>
              <td>
                {rec.onlineAtAccept === true ? "在线" : rec.onlineAtAccept === false ? "离线" : "—"}
                {rec.rssi != null ? `（${rec.rssi} dBm）` : ""}
              </td>
            </tr>
            <tr>
              <th>房间尺寸</th>
              <td>{formatRoomDimensions(rec.roomWidthM, rec.roomLongM)}</td>
              <th>布局配置</th>
              <td>{formatMountLayout(rec.radarLayoutConfig)}</td>
            </tr>
            <tr>
              <th>三轴倾角</th>
              <td colSpan={3}>
                {rec.angle
                  ? `x ${rec.angle.x.toFixed(1)}° · y ${rec.angle.y.toFixed(1)}° · z ${rec.angle.z.toFixed(1)}°${
                      rec.angleDriftDeg != null ? `（最大偏差 ${rec.angleDriftDeg.toFixed(1)}°）` : ""
                    }${rec.anglePass != null ? (rec.anglePass ? " · 达标" : " · 超差") : ""}`
                  : "—"}
              </td>
            </tr>
            {rec.remarks && (
              <tr>
                <th>验收备注</th>
                <td colSpan={3}>{rec.remarks}</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      <PaperChecklist items={rec.checklist} />
      <PaperPhotoPages kind="point" photos={rec.photos} />
      <PaperSignatures
        left={{ label: "实施人员签字", name: rec.installerName, fileId: rec.installerSignatureFileId }}
        right={{ label: "客户签收签字", name: rec.customerName, fileId: rec.customerSignatureFileId }}
      />
      <footer className="dlv-paper-foot" data-pdf-skip>
        点位安装验收归档文件 · {rec.reportNo}
      </footer>
    </>
  );
}

function ProjectAcceptancePaper({ rec }: { rec: ProjectAcceptanceRecord }) {
  const c = deliveryConclusionTag(rec.result);
  const badgeCls = c.color === "success" ? "ok" : c.color === "warning" ? "warn" : "err";
  const rate = rec.totalPoints > 0 ? Math.round((rec.passedPoints / rec.totalPoints) * 100) : 0;
  const pointChunks = chunk(rec.pointSnapshots, 14);

  return (
    <>
      <header className="dlv-paper-hero" data-pdf-block>
        <div className="dlv-paper-hero-top">
          <div>
            <h1>项目实施总验收报告</h1>
            <p>{rec.orgName} · {rec.projectName}</p>
          </div>
          <dl className="dlv-paper-hero-meta">
            <dt>总验收编号</dt>
            <dd>{rec.reportNo}</dd>
            <dt>验收时间</dt>
            <dd>{formatDateTime(rec.acceptedAt)}</dd>
          </dl>
        </div>
        <div className="dlv-paper-verdict">
          <span>
            点位通过 {rec.passedPoints} / {rec.totalPoints}（{rate}%） · 已勘察 {rec.surveyedCount} 间
          </span>
          <span className={`dlv-paper-badge ${badgeCls}`}>{c.label}</span>
        </div>
      </header>

      <section className="dlv-paper-sec" data-pdf-block>
        <h2>项目交付概况</h2>
        <table className="dlv-paper-grid">
          <tbody>
            <tr>
              <th>所属机构</th>
              <td>{rec.orgName}</td>
              <th>项目名称</th>
              <td>{rec.projectName}</td>
            </tr>
            <tr>
              <th>点位总数</th>
              <td>{rec.totalPoints} 个</td>
              <th>已通过点位</th>
              <td>{rec.passedPoints} 个（完成率 {rate}%）</td>
            </tr>
            <tr>
              <th>实施负责人</th>
              <td>{rec.installerName}</td>
              <th>客户签收人</th>
              <td>{[rec.customerName, rec.customerTitle].filter(Boolean).join(" · ")}</td>
            </tr>
            {rec.customerOrg && (
              <tr>
                <th>签收单位</th>
                <td colSpan={3}>{rec.customerOrg}</td>
              </tr>
            )}
            {rec.remarks && (
              <tr>
                <th>总验收说明</th>
                <td colSpan={3}>{rec.remarks}</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      <PaperChecklist items={rec.checklist} />

      {pointChunks.map((slice, idx) => (
        <section key={idx} className="dlv-paper-sec" data-pdf-block>
          {idx === 0 && <h2>项目点位验收明细（共 {rec.pointSnapshots.length} 个点位）</h2>}
          <table className="dlv-paper-table">
            <thead>
              <tr>
                <th style={{ width: "30%" }}>位置</th>
                <th style={{ width: "22%" }}>雷达 SN</th>
                <th style={{ width: "14%" }}>验收结论</th>
                <th style={{ width: "18%" }}>验收单号</th>
                <th style={{ width: "16%" }}>验收时间</th>
              </tr>
            </thead>
            <tbody>
              {slice.map((pt) => (
                <tr key={pt.pointKey}>
                  <td>{formatPlace(pt)}</td>
                  <td>{pt.sn || "—"}</td>
                  <td className={pt.accepted ? "dlv-paper-pass" : ""}>
                    {pt.result ? deliveryConclusionTag(pt.result).label : pt.accepted ? "已验收" : "待验收"}
                  </td>
                  <td>{pt.reportNo || "—"}</td>
                  <td>{formatDateTime(pt.acceptedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}

      <PaperPhotoPages kind="project" photos={rec.photos} />
      <PaperSignatures
        left={{ label: "实施方签字", name: rec.installerName, fileId: rec.installerSignatureFileId }}
        right={{ label: "客户方签字", name: rec.customerName, fileId: rec.customerSignatureFileId }}
      />
      <footer className="dlv-paper-foot" data-pdf-skip>
        项目总验收归档文件 · {rec.reportNo}
      </footer>
    </>
  );
}

function PaperChecklist({ items }: { items: DeliveryCheckItem[] }) {
  if (!items.length) return null;
  return (
    <section className="dlv-paper-sec" data-pdf-block>
      <h2>核验清单</h2>
      <table className="dlv-paper-table">
        <thead>
          <tr>
            <th>检查项</th>
            <th style={{ width: 62 }}>结果</th>
            <th style={{ width: 110 }}>核验值</th>
            <th style={{ width: 150 }}>备注</th>
          </tr>
        </thead>
        <tbody>
          {items.map((x, i) => (
            <tr key={`${x.key}-${i}`}>
              <td>{x.label}</td>
              <td className={x.passed ? "dlv-paper-pass" : "dlv-paper-fail"}>{x.passed ? "通过" : "未通过"}</td>
              <td>{x.value || "—"}</td>
              <td>{x.note || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function PaperPhotoPages({ kind, photos }: { kind: "survey" | "point" | "project"; photos: TaggedPhoto[] }) {
  if (!photos.length) return null;
  const groups = chunk(photos, 4);
  return (
    <>
      {groups.map((slice, idx) => (
        <section key={idx} className="dlv-paper-sec" data-pdf-block>
          {idx === 0 && <h2>现场照片与附件（共 {photos.length} 张）</h2>}
          <div className="dlv-paper-photos">
            {slice.map((p) => {
              const cat = photoCategoryLabel(kind, p.category);
              return (
                <div key={p.id || p.fileId} className="dlv-paper-photo">
                  <img
                    src={ossFileUrl(p.fileId, 900)}
                    data-oss-id={p.fileId}
                    data-oss-w="900"
                    alt={p.caption || cat}
                  />
                  <div className="dlv-paper-photo-cap">
                    <span>{cat}{p.caption ? ` · ${p.caption}` : ""}</span>
                    <span>{formatDateTime(p.takenAt)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}

function PaperSignatures({
  left,
  right,
}: {
  left: { label: string; name?: string; fileId?: string };
  right: { label: string; name?: string; fileId?: string };
}) {
  return (
    <section className="dlv-paper-sec" data-pdf-block>
      <h2>签字确认</h2>
      <div className="dlv-paper-sigs">
        {[left, right].map((side) => (
          <div key={side.label} className="dlv-paper-sig">
            <div className="dlv-paper-sig-label">
              <span>{side.label}</span>
              <b>{side.name || "—"}</b>
            </div>
            <div className="dlv-paper-sig-box">
              {side.fileId ? (
                <img src={ossFileUrl(side.fileId)} data-oss-id={side.fileId} alt={side.label} />
              ) : (
                <span style={{ color: "#99A0B8", fontSize: 12 }}>未签字</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
