type IssueProperty =
  | "fills"
  | "strokes"
  | "width"
  | "height"
  | "paddingTop"
  | "paddingRight"
  | "paddingBottom"
  | "paddingLeft"
  | "fontFamily"
  | "fontSize";

type IssueKind = "unlinked" | "foreign";

type VariableInfo = {
  id: string;
  name: string;
  resolvedType: VariableResolvedDataType;
  collectionName: string;
};

type AuditIssue = {
  id: string;
  nodeId: string;
  nodeName: string;
  property: IssueProperty;
  value: string;
  kind: IssueKind;
  paintIndex?: number;
  foreignSourceName?: string;
  suggestedVariableId?: string;
  suggestedVariableName?: string;
};

type MatchInfo = {
  id: string;
  nodeId: string;
  nodeName: string;
  property: IssueProperty;
  value: string;
  variableId: string;
  variableName: string;
  variableValue: string;
};

const overlayPrefix = "StyleSync:Overlay:";

type OverlayStyle = {
  color: RGB;
  fillOpacity: number;
  strokeOpacity: number;
  strokeWeight: number;
};

const sectionOverlayStyle: OverlayStyle = {
  color: { r: 0.231, g: 0.51, b: 0.965 },
  fillOpacity: 0.08,
  strokeOpacity: 0.55,
  strokeWeight: 1.5,
};

const containerOverlayStyle: OverlayStyle = {
  color: { r: 0.545, g: 0.361, b: 0.965 },
  fillOpacity: 0.06,
  strokeOpacity: 0.48,
  strokeWeight: 1.5,
};

const rowOverlayStyle: OverlayStyle = {
  color: { r: 0.078, g: 0.722, b: 0.651 },
  fillOpacity: 0.06,
  strokeOpacity: 0.45,
  strokeWeight: 1.5,
};

const columnOverlayStyle: OverlayStyle = {
  color: { r: 0.133, g: 0.773, b: 0.369 },
  fillOpacity: 0.06,
  strokeOpacity: 0.45,
  strokeWeight: 1.5,
};

const textOverlayStyle: OverlayStyle = {
  color: { r: 0.925, g: 0.282, b: 0.6 },
  fillOpacity: 0.1,
  strokeOpacity: 0.6,
  strokeWeight: 1.5,
};

const defaultOverlayStyle: OverlayStyle = {
  color: { r: 0.45, g: 0.45, b: 0.45 },
  fillOpacity: 0.05,
  strokeOpacity: 0.35,
  strokeWeight: 1.5,
};

figma.showUI(__html__, { width: 420, height: 640, themeColors: true });

const issueMap = new Map<string, AuditIssue>();
const matchMap = new Map<string, MatchInfo[]>();
let cachedVariables: VariableInfo[] = [];
let lastSelection: readonly SceneNode[] = [];
let suppressSelectionUpdate = false;

function isOverlayNode(node: SceneNode) {
  return node.name.startsWith(overlayPrefix);
}

function clonePaints(paints: ReadonlyArray<Paint>) {
  return paints.map((paint) => JSON.parse(JSON.stringify(paint))) as Paint[];
}

type LibraryVariableMap = Map<string, string>;

function getBoundVariableId(boundValue: unknown) {
  if (!boundValue) return null;
  if (Array.isArray(boundValue)) {
    return boundValue[0]?.id ?? null;
  }
  if (typeof boundValue === "object" && boundValue !== null && "id" in boundValue) {
    return (boundValue as { id?: string }).id ?? null;
  }
  return null;
}

function getBoundVariableIdForPaint(node: SceneNode, field: "fills" | "strokes", index: number) {
  const bound = (node as SceneNode & { boundVariables?: Record<string, unknown> }).boundVariables;
  if (!bound) return null;
  const list = bound[field] as Array<Record<string, unknown>> | undefined;
  const entry = list?.[index];
  const colorBinding = entry?.color;
  return getBoundVariableId(colorBinding);
}

function getBoundVariableIdForField(node: SceneNode, field: string) {
  const bound = (node as SceneNode & { boundVariables?: Record<string, unknown> }).boundVariables;
  if (!bound) return null;
  return getBoundVariableId(bound[field]);
}

function isLocalVariable(variable: Variable | null, localCollectionIds: Set<string>) {
  if (!variable) return false;
  return !variable.remote && localCollectionIds.has(variable.variableCollectionId);
}

function formatNumber(value: number) {
  return `${Math.round(value)}px`;
}

function colorToHex(color: RGB | RGBA) {
  const toHex = (channel: number) => {
    const hex = Math.round(channel * 255).toString(16);
    return hex.length === 1 ? `0${hex}` : hex;
  };
  return `#${toHex(color.r)}${toHex(color.g)}${toHex(color.b)}`;
}

function formatVariableValue(value: VariableValue) {
  if (typeof value === "number") {
    return formatNumber(value);
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "object" && value !== null && "r" in value && "g" in value && "b" in value) {
    return colorToHex(value as RGB | RGBA);
  }
  return "Unknown";
}

function isColorValue(value: VariableValue): value is RGB | RGBA {
  return typeof value === "object" && value !== null && "r" in value && "g" in value && "b" in value;
}

function isColorMatch(paint: SolidPaint, value: VariableValue) {
  if (!isColorValue(value)) return false;
  const epsilon = 0.01;
  const matches =
    Math.abs(paint.color.r - value.r) <= epsilon &&
    Math.abs(paint.color.g - value.g) <= epsilon &&
    Math.abs(paint.color.b - value.b) <= epsilon;
  if (!matches) return false;
  if ("a" in value) {
    const opacity = paint.opacity ?? 1;
    return Math.abs(opacity - value.a) <= epsilon;
  }
  return true;
}

function addMatch(
  map: Map<string, MatchInfo[]>,
  node: SceneNode,
  property: IssueProperty,
  value: string,
  variable: Variable,
  resolvedValue: VariableValue
) {
  const list = map.get(node.id) ?? [];
  const matchId = `${node.id}:${property}:${variable.id}`;
  if (!list.some((item) => item.id === matchId)) {
    list.push({
      id: matchId,
      nodeId: node.id,
      nodeName: node.name || node.type,
      property,
      value,
      variableId: variable.id,
      variableName: variable.name,
      variableValue: formatVariableValue(resolvedValue),
    });
  }
  map.set(node.id, list);
}

function addMatchingFloatVariables(
  node: SceneNode,
  property: IssueProperty,
  value: number,
  variables: Variable[],
  map: Map<string, MatchInfo[]>
) {
  variables.forEach((variable) => {
    const resolved = variable.resolveForConsumer(node).value;
    if (typeof resolved !== "number") return;
    if (Math.round(resolved) === Math.round(value)) {
      addMatch(map, node, property, formatNumber(value), variable, resolved);
    }
  });
}

function addMatchingStringVariables(
  node: SceneNode,
  property: IssueProperty,
  value: string,
  variables: Variable[],
  map: Map<string, MatchInfo[]>
) {
  variables.forEach((variable) => {
    const resolved = variable.resolveForConsumer(node).value;
    if (typeof resolved !== "string") return;
    if (resolved === value) {
      addMatch(map, node, property, value, variable, resolved);
    }
  });
}

function addMatchingColorVariables(
  node: SceneNode,
  property: IssueProperty,
  paint: SolidPaint,
  variables: Variable[],
  map: Map<string, MatchInfo[]>
) {
  variables.forEach((variable) => {
    const resolved = variable.resolveForConsumer(node).value;
    if (!isColorMatch(paint, resolved)) return;
    addMatch(map, node, property, formatPaint(paint), variable, resolved);
  });
}

function getSuggestedMatch(issue: AuditIssue) {
  if (issue.kind !== "unlinked") return null;
  const matches = matchMap.get(issue.nodeId) ?? [];
  const match = matches.find((item) => item.property === issue.property && item.value === issue.value);
  if (!match) return null;
  return { id: match.variableId, name: match.variableName };
}

async function getForeignIssue(
  node: SceneNode,
  property: IssueProperty,
  value: string,
  variableId: string,
  localCollectionIds: Set<string>,
  variableCache: Map<string, Variable | null>,
  libraryVariableMap: LibraryVariableMap,
  paintIndex?: number
) {
  const variable = await getVariableCached(variableId, variableCache);
  const isLocal = isLocalVariable(variable, localCollectionIds);
  if (!isLocal) {
    return {
      id: `${node.id}:${property}${paintIndex !== undefined ? `:${paintIndex}` : ""}`,
      nodeId: node.id,
      nodeName: node.name || node.type,
      property,
      value,
      kind: "foreign" as IssueKind,
      paintIndex,
      foreignSourceName: variable?.key
        ? libraryVariableMap.get(variable.key) || "Remote library"
        : "Remote library",
    };
  }
  return null;
}

function formatPaint(paint: Paint) {
  if (paint.type === "SOLID") {
    return colorToHex(paint.color);
  }
  return paint.type;
}

function getOverlayStyle(node: SceneNode): OverlayStyle {
  if (node.type === "SECTION") return sectionOverlayStyle;
  if (node.type === "TEXT") return textOverlayStyle;
  if ("layoutMode" in node) {
    const layoutMode = (node as AutoLayoutMixin).layoutMode;
    if (layoutMode === "HORIZONTAL") return rowOverlayStyle;
    if (layoutMode === "VERTICAL") return columnOverlayStyle;
  }
  if (
    node.type === "FRAME" ||
    node.type === "GROUP" ||
    node.type === "COMPONENT" ||
    node.type === "INSTANCE" ||
    node.type === "COMPONENT_SET"
  ) {
    return containerOverlayStyle;
  }
  return defaultOverlayStyle;
}

function isOverlayCandidate(node: SceneNode) {
  if (
    node.type === "SECTION" ||
    node.type === "TEXT" ||
    node.type === "FRAME" ||
    node.type === "GROUP" ||
    node.type === "COMPONENT" ||
    node.type === "INSTANCE" ||
    node.type === "COMPONENT_SET"
  ) {
    return true;
  }
  if ("layoutMode" in node) return true;
  return false;
}

async function createOverlay(
  node: SceneNode,
  style: OverlayStyle,
  count: number,
  badgeOnly = false,
  forceSoftFill = false,
  forceOutline = false
) {
  const bounds = node.absoluteBoundingBox;
  if (!bounds) return;
  const useFill = !badgeOnly && count > 0;
  if (useFill || forceSoftFill || forceOutline) {
    const overlay = figma.createRectangle();
    overlay.name = `${overlayPrefix}${node.id}`;
    overlay.x = bounds.x;
    overlay.y = bounds.y;
    overlay.resizeWithoutConstraints(bounds.width, bounds.height);
    const fillOpacity = forceOutline
      ? Math.min(style.fillOpacity, 0.04)
      : forceSoftFill
        ? Math.min(style.fillOpacity, 0.06)
        : style.fillOpacity;
    const strokeOpacity = forceOutline
      ? Math.max(style.strokeOpacity, 0.7)
      : forceSoftFill
        ? Math.min(style.strokeOpacity, 0.35)
        : style.strokeOpacity;
    overlay.fills = [
      {
        type: "SOLID",
        color: { r: style.color.r, g: style.color.g, b: style.color.b },
        opacity: fillOpacity,
      },
    ];
    overlay.strokes = [
      {
        type: "SOLID",
        color: { r: style.color.r, g: style.color.g, b: style.color.b },
        opacity: strokeOpacity,
      },
    ];
    if ("strokeDashes" in overlay) {
      (overlay as unknown as { strokeDashes: number[] }).strokeDashes = [6, 4];
    }
    overlay.strokeWeight = forceOutline ? Math.max(style.strokeWeight, 2) : style.strokeWeight;
    overlay.locked = true;
    figma.currentPage.appendChild(overlay);
  }
}

function clearOverlays() {
  figma.currentPage
    .findAll((node) => isOverlayNode(node))
    .forEach((node) => node.remove());
}

function collectDescendants(node: SceneNode, list: SceneNode[]) {
  if (!isOverlayNode(node)) {
    list.push(node);
  }
  if ("children" in node) {
    node.children.forEach((child) => collectDescendants(child, list));
  }
}

function getTargetNodes() {
  const selection = figma.currentPage.selection;
  if (selection.length > 0) {
    const nodes: SceneNode[] = [];
    selection.forEach((node) => collectDescendants(node, nodes));
    return nodes;
  }
  return figma.currentPage.findAll((node) => !isOverlayNode(node));
}

function getPaddingValue(node: AutoLayoutMixin, field: IssueProperty) {
  if (field === "paddingTop") return node.paddingTop;
  if (field === "paddingRight") return node.paddingRight;
  if (field === "paddingBottom") return node.paddingBottom;
  if (field === "paddingLeft") return node.paddingLeft;
  return null;
}

async function auditNode(
  node: SceneNode,
  localCollectionIds: Set<string>,
  variableCache: Map<string, Variable | null>,
  libraryVariableMap: LibraryVariableMap,
  localVariableGroups: {
    float: Variable[];
    string: Variable[];
    color: Variable[];
  }
) {
  const issues: AuditIssue[] = [];
  const nodeName = node.name || node.type;

  if ("fills" in node) {
    const fills = node.fills as ReadonlyArray<Paint> | typeof figma.mixed;
    if (fills !== figma.mixed) {
      for (let index = 0; index < fills.length; index += 1) {
        const paint = fills[index];
        if (paint.type !== "SOLID") continue;
        const boundVariableId = getBoundVariableIdForPaint(node, "fills", index);
        if (boundVariableId) {
          const variable = await getVariableCached(boundVariableId, variableCache);
          const isLocal = isLocalVariable(variable, localCollectionIds);
          if (!isLocal) {
            issues.push({
              id: `${node.id}:fills:${index}`,
              nodeId: node.id,
              nodeName,
              property: "fills",
              value: formatPaint(paint),
              kind: "foreign",
              paintIndex: index,
              foreignSourceName: variable?.key
                ? libraryVariableMap.get(variable.key) || "Remote library"
                : "Remote library",
            });
          }
          continue;
        }
        issues.push({
          id: `${node.id}:fills:${index}`,
          nodeId: node.id,
          nodeName,
          property: "fills",
          value: formatPaint(paint),
          kind: "unlinked",
          paintIndex: index,
        });
        addMatchingColorVariables(node, "fills", paint, localVariableGroups.color, matchMap);
      }
    }
  }

  if ("strokes" in node) {
    const strokes = node.strokes as ReadonlyArray<Paint> | typeof figma.mixed;
    if (strokes !== figma.mixed) {
      for (let index = 0; index < strokes.length; index += 1) {
        const paint = strokes[index];
        if (paint.type !== "SOLID") continue;
        const boundVariableId = getBoundVariableIdForPaint(node, "strokes", index);
        if (boundVariableId) {
          const variable = await getVariableCached(boundVariableId, variableCache);
          const isLocal = isLocalVariable(variable, localCollectionIds);
          if (!isLocal) {
            issues.push({
              id: `${node.id}:strokes:${index}`,
              nodeId: node.id,
              nodeName,
              property: "strokes",
              value: formatPaint(paint),
              kind: "foreign",
              paintIndex: index,
              foreignSourceName: variable?.key
                ? libraryVariableMap.get(variable.key) || "Remote library"
                : "Remote library",
            });
          }
          continue;
        }
        issues.push({
          id: `${node.id}:strokes:${index}`,
          nodeId: node.id,
          nodeName,
          property: "strokes",
          value: formatPaint(paint),
          kind: "unlinked",
          paintIndex: index,
        });
        addMatchingColorVariables(node, "strokes", paint, localVariableGroups.color, matchMap);
      }
    }
  }

  if ("paddingTop" in node) {
    const paddingFields: Array<IssueProperty> = [
      "paddingTop",
      "paddingRight",
      "paddingBottom",
      "paddingLeft",
    ];
    for (const field of paddingFields) {
      const value = getPaddingValue(node as AutoLayoutMixin, field);
      if (value === null) continue;
      const boundVariableId = getBoundVariableIdForField(node, field);
      if (boundVariableId) {
        const foreignIssue = await getForeignIssue(
          node,
          field,
          formatNumber(value),
          boundVariableId,
          localCollectionIds,
          variableCache,
          libraryVariableMap
        );
        if (foreignIssue) {
          issues.push(foreignIssue);
        }
        continue;
      }
      if (typeof value === "number") {
        issues.push({
          id: `${node.id}:${field}`,
          nodeId: node.id,
          nodeName,
          property: field,
          value: formatNumber(value),
          kind: "unlinked",
        });
        addMatchingFloatVariables(node, field, value, localVariableGroups.float, matchMap);
      }
    }
  }


  if (node.type === "TEXT") {
    const textNode = node as TextNode;
    if (textNode.fontSize !== figma.mixed) {
      const boundVariableId = getBoundVariableIdForField(textNode, "fontSize");
      if (boundVariableId) {
        const foreignIssue = await getForeignIssue(
          node,
          "fontSize",
          `${textNode.fontSize}px`,
          boundVariableId,
          localCollectionIds,
          variableCache,
          libraryVariableMap
        );
        if (foreignIssue) {
          issues.push(foreignIssue);
        }
      } else {
        issues.push({
          id: `${node.id}:fontSize`,
          nodeId: node.id,
          nodeName,
          property: "fontSize",
          value: `${textNode.fontSize}px`,
          kind: "unlinked",
        });
        addMatchingFloatVariables(node, "fontSize", textNode.fontSize, localVariableGroups.float, matchMap);
      }
    }

    if (textNode.fontName !== figma.mixed) {
      const boundVariableId = getBoundVariableIdForField(textNode, "fontFamily");
      if (boundVariableId) {
        const foreignIssue = await getForeignIssue(
          node,
          "fontFamily",
          textNode.fontName.family,
          boundVariableId,
          localCollectionIds,
          variableCache,
          libraryVariableMap
        );
        if (foreignIssue) {
          issues.push(foreignIssue);
        }
      } else {
        issues.push({
          id: `${node.id}:fontFamily`,
          nodeId: node.id,
          nodeName,
          property: "fontFamily",
          value: textNode.fontName.family,
          kind: "unlinked",
        });
        addMatchingStringVariables(
          node,
          "fontFamily",
          textNode.fontName.family,
          localVariableGroups.string,
          matchMap
        );
      }
    }
  }

  const sizeTypes = new Set<NodeType>([
    "FRAME",
    "SECTION",
    "RECTANGLE",
    "COMPONENT",
    "INSTANCE",
  ]);
  if (sizeTypes.has(node.type)) {
    const widthValue = Math.round(node.width);
    const heightValue = Math.round(node.height);
    const widthVariableId = getBoundVariableIdForField(node, "width");
    if (widthVariableId) {
      const foreignIssue = await getForeignIssue(
        node,
        "width",
        formatNumber(widthValue),
        widthVariableId,
        localCollectionIds,
        variableCache,
        libraryVariableMap
      );
      if (foreignIssue) {
        issues.push(foreignIssue);
      }
    } else {
      issues.push({
        id: `${node.id}:width`,
        nodeId: node.id,
        nodeName,
        property: "width",
        value: formatNumber(widthValue),
        kind: "unlinked",
      });
      addMatchingFloatVariables(node, "width", widthValue, localVariableGroups.float, matchMap);
    }

    const heightVariableId = getBoundVariableIdForField(node, "height");
    if (heightVariableId) {
      const foreignIssue = await getForeignIssue(
        node,
        "height",
        formatNumber(heightValue),
        heightVariableId,
        localCollectionIds,
        variableCache,
        libraryVariableMap
      );
      if (foreignIssue) {
        issues.push(foreignIssue);
      }
    } else {
      issues.push({
        id: `${node.id}:height`,
        nodeId: node.id,
        nodeName,
        property: "height",
        value: formatNumber(heightValue),
        kind: "unlinked",
      });
      addMatchingFloatVariables(node, "height", heightValue, localVariableGroups.float, matchMap);
    }
  }

  const resolvedIssues: AuditIssue[] = [];
  for (const issue of issues) {
    if (issue.kind === "unlinked") {
      resolvedIssues.push(issue);
      continue;
    }
    const boundVariableId =
      issue.paintIndex !== undefined
        ? issue.property === "fills"
          ? getBoundVariableIdForPaint(node, "fills", issue.paintIndex)
          : getBoundVariableIdForPaint(node, "strokes", issue.paintIndex)
        : getBoundVariableIdForField(node, issue.property);
    if (!boundVariableId) {
      continue;
    }
    const variable = await getVariableCached(boundVariableId, variableCache);
    const isLocal = isLocalVariable(variable, localCollectionIds);
    if (!isLocal) {
      issue.kind = "foreign";
      issue.foreignSourceName = variable?.key
        ? libraryVariableMap.get(variable.key) || "Remote library"
        : "Remote library";
      resolvedIssues.push(issue);
    }
  }

  return resolvedIssues;
}

async function getVariablesForUi(collectionNames: Map<string, string>) {
  const variables = await figma.variables.getLocalVariablesAsync();
  cachedVariables = variables.map((variable) => ({
    id: variable.id,
    name: variable.name,
    resolvedType: variable.resolvedType,
    collectionName: collectionNames.get(variable.variableCollectionId) || "Local collection",
  }));
  return variables;
}

async function getLocalCollectionMap() {
  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  const ids = new Set(collections.map((collection) => collection.id));
  const nameMap = new Map(collections.map((collection) => [collection.id, collection.name]));
  return { ids, nameMap };
}

async function getLibraryVariableMap() {
  const libraryMap: LibraryVariableMap = new Map();
  const collections = await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync();
  const variablesByCollection = await Promise.all(
    collections.map(async (collection) => ({
      collection,
      variables: await figma.teamLibrary.getVariablesInLibraryCollectionAsync(collection.key),
    }))
  );
  variablesByCollection.forEach(({ collection, variables }) => {
    variables.forEach((variable) => {
      libraryMap.set(variable.key, collection.name);
    });
  });
  return libraryMap;
}

async function getVariableCached(
  variableId: string,
  cache: Map<string, Variable | null>
) {
  if (cache.has(variableId)) return cache.get(variableId) ?? null;
  const variable = await figma.variables.getVariableByIdAsync(variableId);
  cache.set(variableId, variable);
  return variable;
}

function postSelectionMeta(selection: readonly SceneNode[]) {
  const selectionNames = selection.map((node) => node.name || node.type).filter((name) => name.length > 0);
  figma.ui.postMessage({
    type: "selection-meta",
    selectionCount: selection.length,
    selectionNames: selectionNames.slice(0, 5).join(", "),
  });
}

function postSelectionNodes(selection: readonly SceneNode[]) {
  figma.ui.postMessage({
    type: "selection-nodes",
    selectionNodes: selection.map((node) => ({
      id: node.id,
      name: node.name || node.type,
    })),
  });
}

function postEmptyAudit() {
  figma.ui.postMessage({
    type: "audit",
    issues: [],
    variables: [],
    matches: [],
    stats: {
      nodesScanned: 0,
      issuesCount: 0,
      matchesCount: 0,
    },
  });
}

async function auditAndRender(selectedNodes?: SceneNode[], selectionMap?: Map<string, Set<string>>) {
  await figma.currentPage.loadAsync();
  clearOverlays();
  issueMap.clear();
  matchMap.clear();
  postSelectionMeta(figma.currentPage.selection);
  postSelectionNodes(figma.currentPage.selection);
  let localCollectionIds = new Set<string>();
  let localCollectionNames = new Map<string, string>();
  let localVariables: Variable[] = [];
  try {
    const localCollections = await getLocalCollectionMap();
    localCollectionIds = localCollections.ids;
    localCollectionNames = localCollections.nameMap;
  } catch (error) {
    const _error = error;
  }
  try {
    localVariables = await getVariablesForUi(localCollectionNames);
  } catch (error) {
    const _error = error;
    cachedVariables = [];
    localVariables = [];
  }
  const localVariableGroups = {
    float: localVariables.filter((variable) => variable.resolvedType === "FLOAT"),
    string: localVariables.filter((variable) => variable.resolvedType === "STRING"),
    color: localVariables.filter((variable) => variable.resolvedType === "COLOR"),
  };
  let libraryVariableMap: LibraryVariableMap = new Map();
  try {
    libraryVariableMap = await getLibraryVariableMap();
  } catch (error) {
    const _error = error;
    libraryVariableMap = new Map();
  }
  const nodes = selectedNodes && selectedNodes.length > 0 ? selectedNodes : getTargetNodes();
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const issues: AuditIssue[] = [];
  const variableCache = new Map<string, Variable | null>();
  for (const node of nodes) {
    const nodeIssues = await auditNode(
      node,
      localCollectionIds,
      variableCache,
      libraryVariableMap,
      localVariableGroups
    );
    issues.push(...nodeIssues);
  }
  const grouped = new Map<string, AuditIssue[]>();
  issues.forEach((issue) => {
    issueMap.set(issue.id, issue);
    const list = grouped.get(issue.nodeId) ?? [];
    list.push(issue);
    grouped.set(issue.nodeId, list);
  });
  issues.forEach((issue) => {
    const suggestion = getSuggestedMatch(issue);
    if (!suggestion) return;
    issue.suggestedVariableId = suggestion.id;
    issue.suggestedVariableName = suggestion.name;
  });
  if (selectionMap && selectionMap.size > 0) {
    const overlayTargets = new Map<string, SceneNode>();
    nodes.forEach((node) => {
      if (!isOverlayCandidate(node)) return;
      overlayTargets.set(node.id, node);
    });
    for (const node of overlayTargets.values()) {
      const nodeIssues = grouped.get(node.id) ?? [];
      const unlinkedCount = nodeIssues.filter((issue) => issue.kind === "unlinked").length;
      const style = getOverlayStyle(node);
      await createOverlay(node, style, nodeIssues.length, false, true, unlinkedCount > 0);
    }
  } else {
    for (const [nodeId, nodeIssues] of grouped.entries()) {
      const node = nodeMap.get(nodeId);
      if (node && "width" in node) {
        const style = getOverlayStyle(node as SceneNode);
        await createOverlay(node as SceneNode, style, nodeIssues.length);
      }
    }
  }
  const matches = Array.from(matchMap.values()).flat();
  figma.ui.postMessage({
    type: "audit",
    issues,
    variables: cachedVariables,
    matches,
    stats: {
      nodesScanned: nodes.length,
      issuesCount: issues.length,
      matchesCount: matches.length,
    },
  });
}

function getIssueById(id: string) {
  return issueMap.get(id) ?? null;
}

async function selectIssue(issueId: string) {
  const issue = getIssueById(issueId);
  if (!issue) return;
  const node = await figma.getNodeByIdAsync(issue.nodeId);
  if (!node || node.type === "DOCUMENT") return;
  figma.currentPage.selection = [node as SceneNode];
  figma.viewport.scrollAndZoomIntoView([node as SceneNode]);
  figma.ui.postMessage({ type: "selection", issueId });
}

async function applyVariableToIssue(issueId: string, variableId: string) {
  const issue = getIssueById(issueId);
  if (!issue) return;
  const node = await figma.getNodeByIdAsync(issue.nodeId);
  if (!node || node.type === "DOCUMENT") return;
  const variable = await figma.variables.getVariableByIdAsync(variableId);
  if (!variable) return;

  if (issue.property === "fills" || issue.property === "strokes") {
    if (!("fills" in node) || variable.resolvedType !== "COLOR") return;
    const paints = issue.property === "fills" ? (node as GeometryMixin).fills : (node as GeometryMixin).strokes;
    if (paints === figma.mixed) return;
    const index = issue.paintIndex ?? 0;
    const paintsCopy = clonePaints(paints);
    const paint = paintsCopy[index];
    if (!paint || paint.type !== "SOLID") return;
    paintsCopy[index] = figma.variables.setBoundVariableForPaint(paint, "color", variable);
    if (issue.property === "fills") {
      (node as GeometryMixin).fills = paintsCopy;
    } else {
      (node as GeometryMixin).strokes = paintsCopy;
    }
  } else {
    (node as SceneNode & { setBoundVariable: (field: VariableBindableNodeField, variable: Variable | null) => void }).setBoundVariable(
      issue.property as VariableBindableNodeField,
      variable
    );
  }

  void auditAndRender();
}

figma.ui.onmessage = (message: { type: string; issueId?: string; variableId?: string; nodeId?: string }) => {
  if (message.type === "refresh") {
    const selection = figma.currentPage.selection;
    if (selection.length === 0) {
      postSelectionMeta(selection);
      return;
    }
    const selectedNodes: SceneNode[] = [];
    const selectionMap = new Map<string, Set<string>>();
    selection.forEach((node) => {
      const list: SceneNode[] = [];
      collectDescendants(node, list);
      list.forEach((item) => selectedNodes.push(item));
      selectionMap.set(node.id, new Set(list.map((item) => item.id)));
    });
    void auditAndRender(selectedNodes, selectionMap);
  }
  if (message.type === "scan-selection") {
    const selection = figma.currentPage.selection;
    if (selection.length === 0) {
      postSelectionMeta(selection);
      return;
    }
    const selectedNodes: SceneNode[] = [];
    const selectionMap = new Map<string, Set<string>>();
    selection.forEach((node) => {
      const list: SceneNode[] = [];
      collectDescendants(node, list);
      list.forEach((item) => selectedNodes.push(item));
      selectionMap.set(node.id, new Set(list.map((item) => item.id)));
    });
    void auditAndRender(selectedNodes, selectionMap);
  }
  if (message.type === "collapse") {
    const collapsed = "collapsed" in message ? Boolean((message as { collapsed?: boolean }).collapsed) : false;
    figma.ui.resize(collapsed ? 100 : 420, collapsed ? 100 : 640);
  }
  if (message.type === "select-issue" && message.issueId) {
    void selectIssue(message.issueId);
  }
  if (message.type === "apply-variable" && message.issueId && message.variableId) {
    void applyVariableToIssue(message.issueId, message.variableId);
  }
  if (message.type === "apply-suggested-variable" && message.issueId) {
    const issue = getIssueById(message.issueId);
    if (!issue) return;
    const suggestedVariableId = issue.suggestedVariableId ?? getSuggestedMatch(issue)?.id ?? null;
    if (!suggestedVariableId) return;
    void applyVariableToIssue(message.issueId, suggestedVariableId);
  }
  if (message.type === "hover-node") {
    const nodeId = message.nodeId || (message.issueId ? getIssueById(message.issueId)?.nodeId : null);
    if (!nodeId) return;
    void (async () => {
      const node = await figma.getNodeByIdAsync(nodeId);
      if (!node || node.type === "DOCUMENT") return;
      suppressSelectionUpdate = true;
      figma.currentPage.selection = [node as SceneNode];
      figma.viewport.scrollAndZoomIntoView([node as SceneNode]);
    })();
  }
  if (message.type === "hover-clear") {
    suppressSelectionUpdate = true;
    figma.currentPage.selection = [...lastSelection];
  }
};

figma.on("selectionchange", () => {
  void (async () => {
    const selection = figma.currentPage.selection;
    if (!suppressSelectionUpdate) {
      lastSelection = selection;
    }
    if (suppressSelectionUpdate) {
      suppressSelectionUpdate = false;
      return;
    }
    postSelectionMeta(selection);
    postSelectionNodes(selection);
    if (selection.length === 0) {
      clearOverlays();
      postEmptyAudit();
      return;
    }
    const selectedNodes: SceneNode[] = [];
    const selectionMap = new Map<string, Set<string>>();
    selection.forEach((node) => {
      const list: SceneNode[] = [];
      collectDescendants(node, list);
      list.forEach((item) => selectedNodes.push(item));
      selectionMap.set(node.id, new Set(list.map((item) => item.id)));
    });
    void auditAndRender(selectedNodes, selectionMap);
  })();
});

figma.on("close", () => {
  clearOverlays();
});

postSelectionMeta(figma.currentPage.selection);
postEmptyAudit();
