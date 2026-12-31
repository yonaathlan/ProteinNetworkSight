import { FC } from "react";
import { createPortal } from "react-dom";
import { Drug_Info } from "../@types/graphs";
import DrugDetailModal from "./DrugDetailModal";
import { IPanelProps } from "../@types/props";
import { useState } from "react";
import "../styles/Panel.css";
import { set } from "idb-keyval";
import { formatPropagationPath } from "../common/impact";
import { safeGet } from "../common/safeObject";
import { computeNodeScores } from "../common/scores";

const Panel: FC<IPanelProps> = ({
  node,
  drugs,
  organism,
  onClickClose,
  impactResult,
  impactLoading,
  impactError,
  blockedSeeds = [],
  blockedSeedVectorsMap,
  onAddBlockedSeed,
  onRemoveBlockedSeed,
  onSimulateImpact,
  onClearImpact,
  optimizerResult,
  excludedIds = [],
  onToggleExcludeNode,
}) => {

  const [isLoadingUniprot, setIsLoadingUniprot] = useState(false);
  const [isDrugDetailModalOpen, setIsDrugDetailModalOpen] = useState(false);
  const scores = computeNodeScores(node);

  function getDrugComponent() {
    if (
      node == undefined ||
      !Array.isArray(node.drug) ||
      node.drug.length === 0 ||
      !Array.isArray(drugs) ||
      drugs.length === 0
    ) {
      return "drugs not found";
    }
    const drugsComponent = drugs.map((drug, index) => {
      const key = drug.drug_id;
      const ending = index === drugs.length - 1 ? "" : ", ";

      if (drug.DrugBank_ID == undefined || drug.DrugBank_ID == null || drug.DrugBank_ID == "None"){
        return (
          <span className="paragraph-style" key={key} style={{color: "black"}}>
            {drug.drug_name}{ending}
          </span>
        );
      }
      const link = "https://go.drugbank.com/drugs/" + drug.DrugBank_ID;
      return (
        <span key={key}>
          <a href={link} target="_blank" rel="noopener noreferrer">{drug.drug_name}</a>{ending}
        </span>
      );
    })

    drugsComponent.push(
      <button
        key="view-additional-info"
        onClick={() => setIsDrugDetailModalOpen(true)}
      >
        view additional information
      </button>
    )
    return drugsComponent;
  }

  async function handleUniprotLinkClick() {
    setIsLoadingUniprot(true);
    try {
      const uniprotQueryUrl = `https://rest.uniprot.org/uniprotkb/search?query=(reviewed:true)%20AND%20(organism_id:${organism.value})%20AND%20(gene:${node?.string_name})`;
      
      const response = await fetch(uniprotQueryUrl);
      if (!response.ok) {
        throw new Error(`Uniprot API call failed with status ${response.status}`);
      }

      const apiData = await response.json();

      // Safely extract the primary accession ID from the first result
      const primaryAccession: string | undefined = apiData.results?.[0]?.primaryAccession;

      if (!primaryAccession) {
        if (apiData.results?.length === 0) {
          throw new Error("No results found in UniProt response.");
        }
        else{
          throw new Error("No primaryAccession found in UniProt response.");
        }
      }

      // Build the final UniProt entry URL
      const entryUrl = `https://www.uniprot.org/uniprotkb/${primaryAccession}/entry`;
      window.open(entryUrl, "_blank");
    } catch (err) {
      alert("Error fetching Uniprot link: " + err);
    }
    setIsLoadingUniprot(false);
  }

  return (
    <div className="panel-container">
      <div>
        <button onClick={onClickClose} className = "close-button">X</button>
      </div>
      <div>
        <p className="paragraph-style">
          <span className="panel-container-span">Name:</span>
          {node?.id}
        </p>
        <p className="paragraph-style">
          <span className="panel-container-span">STRING Name:</span>
          {node?.string_name}
        </p>
        <p>
          <span className="panel-container-span">Organism:</span>
          {organism.label}
        </p>
        <p>
          <span 
            className="panel-container-span clickable-link"
            onClick={handleUniprotLinkClick}>
              Link to UniProt
          </span>
          {isLoadingUniprot && <span>Loading...</span>}
        </p>
        <p className="paragraph-style">
          <span className="panel-container-span">Weighted Node Degree:</span>
          {node?.linksWeights}
        </p>
        <p className="paragraph-style">
          <span className="panel-container-span">Node Value:</span>
          {node?.size}
          {node?.isActive === false && (
            <span className="optimizer-badge optimizer-badge-nodrug" style={{ marginLeft: 8 }}>
              Inactive (λ × value ≤ 0)
            </span>
          )}
        </p>
        <p className="paragraph-style">
          <span className="panel-container-span">Protein Deviation Score:</span>
          {scores.proteinDeviationScore ?? "N/A"}
        </p>
        <p className="paragraph-style">
          <span className="panel-container-span">Final Score:</span>
          {scores.finalScore ?? "N/A"}
        </p>
        {scores.signedSum !== null && Number.isFinite(scores.signedSum) && (
          <p className="paragraph-style">
            <span className="panel-container-span">Signed Sum:</span>
            {scores.signedSum}
          </p>
        )}
        {node?.vectorValues && (
          <div className="paragraph-style">
            <p>
              <span className="panel-container-span">Overlap Count:</span>
              {node.overlapCount}
            </p>
            <p>
              <span className="panel-container-span">Sign Consensus:</span>
              {node.signConsensus}
            </p>
            <span className="panel-container-span">Vector Breakdown:</span>
            <ul>
              {Object.entries(node.vectorValues).map(([vec, entry]) => (
                <li key={vec}>
                  {vec}:{" "}
                  {Number.isFinite(entry.value)
                    ? entry.value.toFixed(4)
                    : "N/A"}{" "}
                  (raw:{" "}
                  {entry.rawValue !== undefined && Number.isFinite(entry.rawValue)
                    ? entry.rawValue.toFixed(4)
                    : "N/A"}
                  )
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="paragraph-style">
          <span className="panel-container-span">Info:</span> {node?.info}
        </p>
        <p className="paragraph-style">
          <span className="panel-container-span">Drugs:</span>
          {getDrugComponent()}
        </p>
        <p className="paragraph-style">
          <span className="panel-container-span">Links:</span>
          {node && Array.isArray(node.links) ? node.links.join(', ') : ''}
        </p>
        {node && (
          <div className="optimizer-panel-section">
            <p className="paragraph-style">
              <span className="panel-container-span">Target Optimizer</span>
            </p>
            <div className="optimizer-panel-meta">
              {Array.isArray(node.drug) && node.drug.length > 0 ? (
                <span className="optimizer-badge optimizer-badge-druggable">
                  Druggable ({node.drug.length})
                </span>
              ) : (
                <span className="optimizer-badge optimizer-badge-nodrug">
                  No Drug
                </span>
              )}
              <button
                type="button"
                className="optimizer-exclude-btn"
                disabled={!onToggleExcludeNode}
                onClick={() => onToggleExcludeNode?.(node.id)}
              >
                {excludedIds.includes(node.id)
                  ? "Include in Optimizer"
                  : "Exclude from Optimizer"}
              </button>
            </div>
            {optimizerResult &&
              (() => {
                const unconTarget = optimizerResult.unconstrained.targets.find(
                  (t) => t.id === node.id
                );
                const drugTarget =
                  optimizerResult.druggableConstrained.targets.find(
                    (t) => t.id === node.id
                  );
                if (!unconTarget && !drugTarget) {
                  return (
                    <p className="paragraph-style">
                      Not selected in current optimal sets
                    </p>
                  );
                }
                return (
                  <div className="optimizer-panel-roles">
                    {unconTarget && (
                      <p className="paragraph-style">
                        <span className="panel-container-span">
                          Unconstrained Target:
                        </span>
                        +{unconTarget.marginalCollapsePct.toFixed(1)}% marginal
                      </p>
                    )}
                    {drugTarget && (
                      <p className="paragraph-style">
                        <span className="panel-container-span">
                          Druggable Target:
                        </span>
                        +{drugTarget.marginalCollapsePct.toFixed(1)}% marginal
                      </p>
                    )}
                  </div>
                );
              })()}
          </div>
        )}
        {node && (
          <div className="impact-section">
            <p className="paragraph-style">
              <span className="panel-container-span">
                Cascade Impact Simulation
              </span>
            </p>
            <div className="impact-actions">
              <button
                type="button"
                className="impact-simulate-btn"
                disabled={
                  Boolean(impactLoading) ||
                  !node ||
                  node.isActive === false ||
                  (!onAddBlockedSeed && !onSimulateImpact)
                }
                onClick={() =>
                  node &&
                  (onAddBlockedSeed
                    ? onAddBlockedSeed(node.id)
                    : onSimulateImpact?.(node.id))
                }
              >
                {impactLoading ? "Simulating..." : "Simulate Block / Impact"}
              </button>
              {(blockedSeeds.length > 0 ||
                impactResult != null ||
                impactError != null) && (
                <button
                  type="button"
                  className="impact-clear-btn"
                  onClick={() => onClearImpact?.()}
                >
                  Clear All
                </button>
              )}
            </div>
            {blockedSeeds.length > 0 && (
              <div className="impact-seed-chips">
                {blockedSeeds.map((seedId) => {
                  const overlapVectors =
                    safeGet(blockedSeedVectorsMap, seedId) ?? [];
                  const hasMultiOverlap = overlapVectors.length >= 2;
                  return (
                    <button
                      key={seedId}
                      type="button"
                      className={
                        hasMultiOverlap
                          ? "impact-seed-chip impact-seed-chip-overlap"
                          : "impact-seed-chip"
                      }
                      aria-label={`Remove blocked seed ${seedId}`}
                      disabled={Boolean(impactLoading)}
                      onClick={() => onRemoveBlockedSeed?.(seedId)}
                    >
                      {hasMultiOverlap
                        ? `${seedId} (${overlapVectors.length}v: ${overlapVectors.join(", ")}) ×`
                        : `${seedId} ×`}
                    </button>
                  );
                })}
              </div>
            )}
            {impactError && (
              <div className="impact-error" role="alert">
                {impactError}
              </div>
            )}
            {impactResult &&
              (() => {
                const selectedImpact = safeGet(
                  impactResult.impactedByNode,
                  node.id
                );
                const sortedHops = Object.entries(impactResult.hops).sort(
                  ([a], [b]) => Number(a) - Number(b)
                );
                const downstreamNodes = sortedHops.flatMap(([, items]) =>
                  [...items].sort(
                    (a, b) => b.impact - a.impact || a.id.localeCompare(b.id)
                  )
                );
                return (
                  <div className="impact-summary">
                    <p className="paragraph-style">
                      <span className="panel-container-span">
                        Collapse Score (%w):
                      </span>
                      {impactResult.collapseScore.toFixed(1)}%
                    </p>
                    {impactResult.activeBlockedCount !== undefined && (
                      <p className="paragraph-style">
                        <span className="panel-container-span">
                          Active Blocked:
                        </span>
                        {impactResult.activeBlockedCount} /{" "}
                        {impactResult.totalActiveCount ?? 0} (
                        {(impactResult.activeBlockedPct ?? 0).toFixed(1)}%)
                      </p>
                    )}
                    <p className="paragraph-style">
                      {impactResult.impactedWeight.toFixed(2)} /{" "}
                      {impactResult.totalActiveWeight.toFixed(2)} weight,{" "}
                      {impactResult.impactedCount} nodes
                    </p>
                    <div className="impact-hop-counts">
                      <span className="panel-container-span">
                        Impacted Counts by Hop:
                      </span>
                      {sortedHops.length === 0 ? (
                        <p className="paragraph-style">
                          No downstream nodes exceeded threshold
                        </p>
                      ) : (
                        <ul>
                          {sortedHops.map(([hop, items]) => (
                            <li key={hop}>
                              Hop {hop}: {items.length}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    {selectedImpact && (
                      <div className="paragraph-style">
                        <p>
                          <span className="panel-container-span">
                            Selected Node Status:
                          </span>
                          {selectedImpact.hop === 0
                            ? "Seed (Hop 0)"
                            : `Hop ${selectedImpact.hop}`}{" "}
                          (impact {selectedImpact.impact.toFixed(3)})
                        </p>
                        <p>{formatPropagationPath(selectedImpact.path)}</p>
                      </div>
                    )}
                    {downstreamNodes.length > 0 && (
                      <div className="impact-path-list">
                        <span className="panel-container-span">
                          Propagation Paths:
                        </span>
                        <ul>
                          {downstreamNodes.map((item) => (
                            <li key={item.id}>
                              {item.id} (Hop {item.hop}, impact{" "}
                              {item.impact.toFixed(3)}):{" "}
                              {formatPropagationPath(item.path)}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })()}
          </div>
        )}
      </div>
      {isDrugDetailModalOpen &&
        Array.isArray(drugs) &&
        drugs.length > 0 &&
        typeof document !== "undefined" &&
        createPortal(
          <DrugDetailModal
            data={drugs}
            main_target={String(node?.id)}
            exitModal={() => setIsDrugDetailModalOpen(false)}
          />,
          document.body
        )}
    </div>
  );
};

export default Panel;
