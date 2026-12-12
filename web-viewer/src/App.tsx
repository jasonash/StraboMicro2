/**
 * StraboMicro Web Viewer — Main Application
 *
 * Read-only viewer for StraboMicro2 projects.
 * Loads project.json from the server and displays micrographs with tile-based rendering.
 */

import { useState, useEffect, useMemo, useCallback } from 'react';
import { Box, Typography, Tabs, Tab, List, ListItemButton, ListItemText, Drawer, Button } from '@mui/material';
import { TiledViewer } from './components/TiledViewer';
import { PropertiesPanel } from './components/PropertiesPanel';
import { ProjectTree } from './components/ProjectTree';
import { GroupsPanel } from './components/GroupsPanel';
import { Header } from './components/Header';
import { BreadcrumbsBar } from './components/BreadcrumbsBar';
import { SpotsPanel } from './components/SpotsPanel';
import { Footer } from './components/Footer';
import { HttpTileLoader } from './services/tileLoader';
import { viewerLinks, chooseLayout, detailsBeside } from './config/viewerConfig';
import { viewerConfig } from './config/current';
import { fileExists } from './services/fileExists';
import { readJson } from './services/localFiles';
import type { ProjectMetadata, MicrographMetadata, SampleMetadata, Spot } from './types/project-types';

// ============================================================================
// CONFIGURATION
// ============================================================================


// ============================================================================
// HELPERS
// ============================================================================

/** Flatten all micrographs from project hierarchy */
function collectAllMicrographs(project: ProjectMetadata): MicrographMetadata[] {
  const micrographs: MicrographMetadata[] = [];
  for (const dataset of project.datasets || []) {
    for (const sample of dataset.samples || []) {
      for (const micro of sample.micrographs || []) {
        micrographs.push(micro);
      }
    }
  }
  return micrographs;
}

/** Get children of a micrograph */
function getChildren(micrographId: string, allMicrographs: MicrographMetadata[]): MicrographMetadata[] {
  return allMicrographs.filter(m => m.parentID === micrographId);
}

/** Find the parent sample for a micrograph */
function findParentSample(project: ProjectMetadata, micrographId: string): SampleMetadata | null {
  for (const dataset of project.datasets || []) {
    for (const sample of dataset.samples || []) {
      for (const micro of sample.micrographs || []) {
        if (micro.id === micrographId) return sample;
      }
    }
  }
  return null;
}

/** The page's width (inside an iframe: the frame's), kept current on resize */
function useWindowSize(): { width: number; height: number } {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

// ============================================================================
// MAIN APP
// ============================================================================

export default function App() {
  const [project, setProject] = useState<ProjectMetadata | null>(null);
  const [activeMicrographId, setActiveMicrographId] = useState<string | null>(null);
  const [selectedSpot, setSelectedSpot] = useState<Spot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sidebarTab, setSidebarTab] = useState(0);

  const [hasPdf, setHasPdf] = useState(false);
  const { width: viewerWidth, height: viewerHeight } = useWindowSize();
  const layout = chooseLayout(viewerConfig.layout, viewerWidth, viewerHeight);
  const beside = detailsBeside(viewerWidth);
  // Compact layout: the details panel's open state once the viewer has
  // toggled it; until then it is open when it fits beside the image
  const [detailsChoice, setDetailsChoice] = useState<boolean | null>(null);
  const detailsOpen = detailsChoice ?? beside;
  // Phone layout: the sheet open over the image, if any
  const [sheet, setSheet] = useState<'micrographs' | 'details' | null>(null);

  const config = viewerConfig;
  const { projectId, baseUrl } = config;

  const tileLoader = useMemo(() => {
    if (!projectId) return null;
    return new HttpTileLoader(baseUrl, projectId);
  }, [baseUrl, projectId]);

  const allMicrographs = useMemo(() => {
    if (!project) return [];
    return collectAllMicrographs(project);
  }, [project]);

  // Active micrograph data
  const activeMicrograph = useMemo(() => {
    if (!activeMicrographId) return null;
    return allMicrographs.find(m => m.id === activeMicrographId) || null;
  }, [activeMicrographId, allMicrographs]);

  // Spots for active micrograph
  const activeSpots = useMemo(() => {
    return activeMicrograph?.spots || [];
  }, [activeMicrograph]);

  // Child micrographs (overlays) for the active micrograph
  const childMicrographs = useMemo(() => {
    if (!activeMicrographId) return [];
    return allMicrographs.filter(m => m.parentID === activeMicrographId);
  }, [activeMicrographId, allMicrographs]);

  // Parent sample for active micrograph
  const activeSample = useMemo(() => {
    if (!project || !activeMicrographId) return null;
    // For child micrographs, find the root micrograph's sample
    let rootId = activeMicrographId;
    const micro = allMicrographs.find(m => m.id === rootId);
    if (micro?.parentID) {
      // Walk up to root
      let current = micro;
      while (current?.parentID) {
        const parent = allMicrographs.find(m => m.id === current!.parentID);
        if (!parent) break;
        current = parent;
      }
      rootId = current?.id || rootId;
    }
    return findParentSample(project, rootId);
  }, [project, activeMicrographId, allMicrographs]);

  // ============================================================================
  // LOAD PROJECT
  // ============================================================================

  useEffect(() => {
    if (!projectId) {
      setError(new URLSearchParams(window.location.search).get('p')
        ? 'This project id is not valid. Use ?p=<projectId> in the URL.'
        : 'No project ID provided. Use ?p=<projectId> in the URL.');
      return;
    }

    // Standalone: offer project.pdf only when the folder has one (v1 local
    // saves and failed v2 PDF steps have none)
    if (config.mode === 'standalone' && config.showPdfLink) {
      fileExists(`${baseUrl}/${projectId}/project.pdf`).then(setHasPdf);
    }

    const loadProject = async () => {
      try {
        const url = `${baseUrl}/${projectId}/project.json`;
        const data = await readJson<ProjectMetadata>(url);
        if (!data) throw new Error('Failed to load project');
        setProject(data);

        // Auto-select first root micrograph
        const allMicros = collectAllMicrographs(data);
        const firstRoot = allMicros.find(m => !m.parentID);
        if (firstRoot) {
          setActiveMicrographId(firstRoot.id);
        }
      } catch (err) {
        setError(`Unable to load project ${projectId}.`);
        console.error(err);
      }
    };

    loadProject();
  }, [projectId, baseUrl, config]);

  const links = useMemo(
    () => (projectId ? viewerLinks(config, projectId, hasPdf) : null),
    [config, projectId, hasPdf],
  );

  // ============================================================================
  // HANDLERS
  // ============================================================================

  const handleSelectMicrograph = useCallback((id: string) => {
    setActiveMicrographId(id);
    setSelectedSpot(null);
  }, []);

  const handleSpotClick = useCallback((spot: Spot) => {
    setSelectedSpot(spot);
  }, []);

  // ============================================================================
  // ERROR STATE
  // ============================================================================

  if (error) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh', bgcolor: 'background.default' }}>
        <Typography sx={{
          color: 'text.secondary'
        }}>{error}</Typography>
      </Box>
    );
  }

  if (!project || !tileLoader || !links) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh', bgcolor: 'background.default' }}>
        <Typography sx={{
          color: 'text.secondary'
        }}>Loading project...</Typography>
      </Box>
    );
  }

  // ============================================================================
  // RENDER
  // ============================================================================

  // Phone layout (src/config/viewerConfig.ts chooseLayout): the image has the
  // whole width. Micrographs and details open as sheets from the bottom, from
  // the two buttons of the bar under the image, so the image is never shared
  // with a column. Choosing a micrograph closes its sheet.
  if (layout === 'phone') {
    const sheetPaper = {
      sx: {
        height: viewerHeight < 500 ? '88dvh' : '70dvh',
        borderTopLeftRadius: 12,
        borderTopRightRadius: 12,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      },
    };
    const sheetTitle = (title: string) => (
      <Box sx={{ display: 'flex', alignItems: 'center', px: 2, py: 1, borderBottom: 1, borderColor: 'divider', flexShrink: 0 }}>
        <Typography variant="subtitle2" sx={{ flex: 1, letterSpacing: 1, textTransform: 'uppercase' }}>{title}</Typography>
        <Button size="small" onClick={() => setSheet(null)}>Close</Button>
      </Box>
    );
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', height: '100dvh' }}>
        {config.showTopBar && <Header projectName={project.name} links={links} showLogo={config.showHeader} dense phone />}

        <BreadcrumbsBar
          micrograph={activeMicrograph}
          allMicrographs={allMicrographs}
          selectedSpotName={selectedSpot?.name}
          onNavigate={handleSelectMicrograph}
        />

        <Box sx={{ flex: 1, position: 'relative' }}>
          <TiledViewer
            micrographId={activeMicrographId}
            spots={activeSpots}
            sketchLayers={activeMicrograph?.sketchLayers}
            scalePixelsPerCentimeter={activeMicrograph?.scalePixelsPerCentimeter}
            childMicrographs={childMicrographs}
            imageWidth={activeMicrograph?.width || activeMicrograph?.imageWidth}
            imageHeight={activeMicrograph?.height || activeMicrograph?.imageHeight}
            isFlipped={activeMicrograph?.isFlipped === true}
            selectedSpotId={selectedSpot?.id || null}
            tileLoader={tileLoader}
            onSpotClick={handleSpotClick}
            onCanvasClick={() => setSelectedSpot(null)}
            onOverlayClick={handleSelectMicrograph}
          />
        </Box>

        {/* The bar under the image: what is shown, and the two sheets */}
        <Box sx={{
          display: 'flex',
          gap: 1,
          px: 1.5,
          py: 1,
          pb: 'calc(8px + env(safe-area-inset-bottom))',
          bgcolor: 'background.paper',
          borderTop: 1,
          borderColor: 'divider',
          flexShrink: 0,
        }}>
          <Button
            variant="outlined"
            color="primary"
            onClick={() => setSheet('micrographs')}
            sx={{ flex: 1, minHeight: 44, minWidth: 0 }}
          >
            Micrographs ({allMicrographs.length})
          </Button>
          <Button
            variant={selectedSpot ? 'contained' : 'outlined'}
            color="primary"
            onClick={() => setSheet('details')}
            sx={{ flex: 1, minHeight: 44, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {selectedSpot ? `Spot: ${selectedSpot.name || 'unnamed'}` : 'Details'}
          </Button>
        </Box>

        <Drawer anchor="bottom" open={sheet === 'micrographs'} onClose={() => setSheet(null)} slotProps={{ paper: sheetPaper }}>
          {sheetTitle('Micrographs')}
          <Box sx={{ flex: 1, overflow: 'auto' }}>
            <ProjectTree
              project={project}
              allMicrographs={allMicrographs}
              activeMicrographId={activeMicrographId}
              tileLoader={tileLoader}
              onSelectMicrograph={(id) => { handleSelectMicrograph(id); setSheet(null); }}
            />
          </Box>
        </Drawer>

        <Drawer anchor="bottom" open={sheet === 'details'} onClose={() => setSheet(null)} slotProps={{ paper: sheetPaper }}>
          {sheetTitle(selectedSpot ? 'Spot details' : 'Details')}
          <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <PropertiesPanel
              project={project}
              micrograph={activeMicrograph}
              spot={selectedSpot}
              sample={activeSample}
              allMicrographs={allMicrographs}
              onDeselectSpot={() => setSelectedSpot(null)}
              onSelectSpot={handleSpotClick}
            />
            {config.showFooter && <Footer appDownloadUrl={links.appDownload} />}
          </Box>
        </Drawer>
      </Box>
    );
  }

  // Compact layout (src/config/viewerConfig.ts chooseLayout): for an iframe
  // in another site's page, as in the EPOS mockup: micrographs in a narrow
  // column, the image, and the details panel behind a Details button (beside
  // the image when it fits, over it otherwise).
  if (layout === 'compact') {
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
        <Header
          projectName={project.name}
          links={links}
          showLogo={config.showHeader}
          dense
          detailsOpen={detailsOpen}
          onToggleDetails={() => setDetailsChoice(!detailsOpen)}
        />

        <Box sx={{ display: 'flex', flex: 1, overflow: 'hidden', position: 'relative' }}>
          <Box sx={{
            width: beside ? 150 : 116,
            bgcolor: 'background.paper',
            borderRight: 1,
            borderColor: 'divider',
            flexShrink: 0,
            overflow: 'auto',
          }}>
            <ProjectTree
              project={project}
              allMicrographs={allMicrographs}
              activeMicrographId={activeMicrographId}
              tileLoader={tileLoader}
              onSelectMicrograph={handleSelectMicrograph}
            />
          </Box>

        {/* Canvas area */}
        <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <BreadcrumbsBar
            micrograph={activeMicrograph}
            allMicrographs={allMicrographs}
            selectedSpotName={selectedSpot?.name}
            onNavigate={handleSelectMicrograph}
          />
          <Box sx={{ flex: 1, position: 'relative' }}>
            <TiledViewer
              micrographId={activeMicrographId}
              spots={activeSpots}
              sketchLayers={activeMicrograph?.sketchLayers}
              scalePixelsPerCentimeter={activeMicrograph?.scalePixelsPerCentimeter}
              childMicrographs={childMicrographs}
              imageWidth={activeMicrograph?.width || activeMicrograph?.imageWidth}
              imageHeight={activeMicrograph?.height || activeMicrograph?.imageHeight}
              isFlipped={activeMicrograph?.isFlipped === true}
              selectedSpotId={selectedSpot?.id || null}
              tileLoader={tileLoader}
              onSpotClick={handleSpotClick}
              onCanvasClick={() => setSelectedSpot(null)}
              onOverlayClick={handleSelectMicrograph}
            />
          </Box>
        </Box>


          {detailsOpen && (
            <Box sx={{
              width: beside ? 260 : 'min(300px, 85%)',
              bgcolor: 'background.paper',
              borderLeft: 1,
              borderColor: 'divider',
              flexShrink: 0,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              ...(beside ? {} : { position: 'absolute', top: 0, right: 0, bottom: 0, zIndex: 2, boxShadow: 6 }),
            }}>
          <PropertiesPanel
            project={project}
            micrograph={activeMicrograph}
            spot={selectedSpot}
            sample={activeSample}
            allMicrographs={allMicrographs}
            onDeselectSpot={() => setSelectedSpot(null)}
            onSelectSpot={handleSpotClick}
          />
            </Box>
          )}
        </Box>

        {config.showFooter && <Footer appDownloadUrl={links.appDownload} />}
      </Box>
    );
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      {/* Header */}
      {config.showTopBar && <Header projectName={project.name} links={links} showLogo={config.showHeader} />}

      {/* Main content */}
      <Box sx={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        {/* Sidebar */}
        <Box sx={{
          width: 240,
          bgcolor: 'background.paper',
          borderRight: 1,
          borderColor: 'divider',
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}>
          <Tabs
            value={sidebarTab}
            onChange={(_, v) => setSidebarTab(v)}
            variant="fullWidth"
            sx={{
              minHeight: 32,
              borderBottom: 1,
              borderColor: 'divider',
              '& .MuiTab-root': {
                minHeight: 32,
                py: 0.5,
                px: 0.5,
                fontSize: '0.7rem',
                fontWeight: 600,
                minWidth: 0,
              },
              '& .MuiTabs-indicator': {
                backgroundColor: 'primary.main',
              },
            }}
          >
            <Tab label="Samples" disableRipple />
            <Tab label="Groups" disableRipple />
            <Tab label="Spots" disableRipple />
            <Tab label="Tags" disableRipple />
          </Tabs>

          <Box sx={{ flex: 1, overflow: 'auto' }}>
            {/* Samples tab */}
            {sidebarTab === 0 && (
              <ProjectTree
                project={project}
                allMicrographs={allMicrographs}
                activeMicrographId={activeMicrographId}
                tileLoader={tileLoader}
                onSelectMicrograph={handleSelectMicrograph}
              />
            )}

            {/* Groups tab */}
            {sidebarTab === 1 && (
              <GroupsPanel
                project={project}
                allMicrographs={allMicrographs}
                activeMicrographId={activeMicrographId}
                tileLoader={tileLoader}
                onSelectMicrograph={handleSelectMicrograph}
              />
            )}

            {/* Spots tab */}
            {sidebarTab === 2 && (
              <SpotsPanel
                project={project}
                onSpotClick={(spot, micrographId) => {
                  setActiveMicrographId(micrographId);
                  setSelectedSpot(spot);
                }}
              />
            )}

            {/* Tags tab */}
            {sidebarTab === 3 && (
              <Box sx={{ p: 1 }}>
                {(project.tags || []).length === 0 ? (
                  <Typography
                    variant="body2"
                    sx={{
                      color: 'text.secondary',
                      fontStyle: 'italic',
                      p: 1
                    }}>No tags</Typography>
                ) : (
                  <List dense disablePadding>
                    {(project.tags || []).map(tag => (
                      <ListItemButton key={tag.id} sx={{ borderRadius: 1, py: 0.5 }}>
                        <ListItemText primary={tag.name} slotProps={{
                          primary: { variant: 'body2' }
                        }} />
                      </ListItemButton>
                    ))}
                  </List>
                )}
              </Box>
            )}
          </Box>
        </Box>

        {/* Canvas area */}
        <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <BreadcrumbsBar
            micrograph={activeMicrograph}
            allMicrographs={allMicrographs}
            selectedSpotName={selectedSpot?.name}
            onNavigate={handleSelectMicrograph}
          />
          <Box sx={{ flex: 1, position: 'relative' }}>
            <TiledViewer
              micrographId={activeMicrographId}
              spots={activeSpots}
              sketchLayers={activeMicrograph?.sketchLayers}
              scalePixelsPerCentimeter={activeMicrograph?.scalePixelsPerCentimeter}
              childMicrographs={childMicrographs}
              imageWidth={activeMicrograph?.width || activeMicrograph?.imageWidth}
              imageHeight={activeMicrograph?.height || activeMicrograph?.imageHeight}
              isFlipped={activeMicrograph?.isFlipped === true}
              selectedSpotId={selectedSpot?.id || null}
              tileLoader={tileLoader}
              onSpotClick={handleSpotClick}
              onCanvasClick={() => setSelectedSpot(null)}
              onOverlayClick={handleSelectMicrograph}
            />
          </Box>
        </Box>

        {/* Right panel — properties */}
        <Box sx={{
          width: 300,
          bgcolor: 'background.paper',
          borderLeft: 1,
          borderColor: 'divider',
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}>
          <PropertiesPanel
            project={project}
            micrograph={activeMicrograph}
            spot={selectedSpot}
            sample={activeSample}
            allMicrographs={allMicrographs}
            onDeselectSpot={() => setSelectedSpot(null)}
            onSelectSpot={handleSpotClick}
          />
        </Box>
      </Box>

      {config.showFooter && <Footer appDownloadUrl={links.appDownload} />}
    </Box>
  );
}

