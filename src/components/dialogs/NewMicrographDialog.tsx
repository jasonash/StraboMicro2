/**
 * New Micrograph Dialog
 *
 * Multi-step wizard for adding a new micrograph (reference or associated) to a sample.
 * Extracted from NewProjectWizard.tsx steps 4-10.
 *
 * Steps:
 * 1. Load Reference Micrograph (file browser)
 * 2. Image Rotation (optional destructive 90° pixel rotation, import-time only)
 * 3. Instrument & Image Information (with periodic table for EDS/WDS)
 * 4. Instrument Data (conditional based on instrument type)
 * 5. Micrograph Metadata (name, polished, notes)
 * 6. Micrograph Orientation (3 methods: unoriented, trend/plunge, fabric reference)
 * 7. Scale Method Selection (3 methods)
 * 8. Scale Input (conditional based on method chosen in Step 7)
 */

import { useState, useEffect, useRef, useMemo } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  MenuItem,
  Box,
  Stack,
  Grow,
  Typography,
  Checkbox,
  FormControlLabel,
  FormGroup,
  FormControl,
  InputLabel,
  Select,
  Divider,
  Radio,
  RadioGroup,
  CircularProgress,
  IconButton,
  Tooltip,
  Alert,
} from '@mui/material';
import { WizardProgress } from '../WizardProgress';
import { useAppStore } from '@/store';
import type { MicrographMetadata } from '@/types/project-types';
import { PeriodicTableModal } from './PeriodicTableModal';
import { InstrumentDatabaseDialog, type InstrumentData } from './InstrumentDatabaseDialog';
import { ScaleBarCanvas, type Tool, type ScaleBarCanvasRef } from '../ScaleBarCanvas';
import PlacementCanvas from './PlacementCanvas';
import AutoPlacementPanel, { type AutoPlacementOutcome } from './AutoPlacementPanel';
import { affineRealScale } from '@/utils/affineScale';
import { PointPlacementCanvas } from './PointPlacementCanvas';
import { AffineRegistrationModal } from './AffineRegistrationModal';
import { isInstrumentInfoComplete } from './InstrumentInfoForm';
import { PanTool, Timeline, RestartAlt, CheckCircle, Cancel, RotateLeft, RotateRight } from '@mui/icons-material';
import type { AffineMatrix, ControlPoint } from '@/utils/affineTransform';
import { partnerImageType, partnerRole, polarizedRole } from '@/utils/polarization';
import {
  bakeAffineTilesForCopy,
  computeCopiedPlacement,
  computeParentAreaPlacement,
  describeCopyPlacementCandidate,
  describeScaleSource,
  listCopyPlacementCandidates,
  listScaleSources,
  parentAreaUnavailableReason,
} from '@/utils/copySizePlacement';
import { findMicrographById } from '@/store/helpers';
import { describeImageLoadError } from '@/utils/imageLoadError';
import type { StitchedMosaic } from '@/services/stitch/stitchApp';
import { originalPlacement, orientedSize, type MosaicOriginal } from '@/services/stitch/keptOriginals';
import type { RectanglePlacement } from '@/services/autoPlace/placementFields';
import { ImageStitcherDialog } from './ImageStitcherDialog';
import { DiscardMosaicDialog } from './DiscardMosaicDialog';
import { showMatchingHalf } from '@/hooks/usePlacementParent';
import {
  isQuarterTurn,
  IDENTITY_ORIENTATION,
  isIdentityOrientation,
  orientationRotateCW,
  orientationRotateCCW,
  toggleOrientationFlip,
  composeOrientations,
  orientationCssTransform,
  orientationLabel,
  type Orientation,
} from '@/utils/rotationUtils';

interface NewMicrographDialogProps {
  isOpen: boolean;
  onClose: () => void;
  sampleId: string | null; // For reference micrographs
  parentMicrographId: string | null; // For associated micrographs
  /** A mosaic from Tools > Image Stitcher...: loaded as the image when the dialog opens */
  initialMosaic?: StitchedMosaic | null;
}

interface MicrographFormData {
  micrographFilePath: string;
  micrographFileName: string;
  micrographWidth: number;
  micrographHeight: number;
  micrographName: string;
  micrographPolished: boolean;
  micrographPolishDescription: string;
  micrographNotes: string;
  // Orientation fields
  orientationMethod: 'unoriented' | 'trendPlunge' | 'fabricReference';
  topTrend: string;
  topPlunge: string;
  topReferenceCorner: 'left' | 'right';
  sideTrend: string;
  sidePlunge: string;
  sideReferenceCorner: 'top' | 'bottom';
  trendPlungeStrike: string;
  trendPlungeDip: string;
  fabricReference: 'xz' | 'yz' | 'xy';
  fabricStrike: string;
  fabricDip: string;
  fabricTrend: string;
  fabricPlunge: string;
  fabricRake: string;
  lookDirection: 'down' | 'up';
  // Scale fields
  scaleMethod:
    | 'Trace Scale Bar'
    | 'Pixel Conversion Factor'
    | 'Copy scale from an existing micrograph'
    | 'Provide Width/Height of Image'
    | 'Use Same Scale as Parent'
    | 'Stretch and Drag'
    | 'Trace Scale Bar and Drag'
    | '';
  scaleBarLineStart: { x: number; y: number } | null;
  scaleBarLineEnd: { x: number; y: number } | null;
  scaleBarLineLengthPixels: string;
  scaleBarPhysicalLength: string;
  scaleBarUnits: string;
  pixels: string;
  physicalLength: string;
  pixelUnits: string;
  imageWidthPhysical: string;
  imageHeightPhysical: string;
  sizeUnits: string;
  // Location fields (for associated micrographs)
  locationMethod:
    | 'Not Located'
    | 'Locate by an approximate point'
    | 'Locate by known grid coordinates'
    | 'Locate as a scaled rectangle'
    | '3-Point Registration'
    | 'Copy from existing micrograph'
    | 'Same area as parent'
    | 'Place automatically on parent'
    | '';
  offsetInParent: {
    X: number;
    Y: number;
  };
  rotationAngle: number;
  scaleX: number;
  scaleY: number;
  opacity: number; // Opacity for associated micrograph overlay (0-1)
  copySourceMicrographId: string; // For the "Copy from existing micrograph" location method
  scaleSourceId: string; // For the "Copy scale from an existing micrograph" scale method (Peter, 2026-10-29)
  // Affine transform fields (for 3-Point Registration)
  affineMatrix: AffineMatrix | null;
  affineControlPoints: ControlPoint[] | null;
  affineBoundsOffset: { x: number; y: number } | null;
  affineTransformedWidth: number | null;
  affineTransformedHeight: number | null;
  affineTileHash: string | null; // Hash used to store/load affine tiles
  // "Place automatically on parent": the found (and possibly adjusted) placement
  autoPlacement: AutoPlacementOutcome | null;
  instrumentType: string;
  otherInstrumentType: string;
  dataType: string;
  imageType: string;
  instrumentBrand: string;
  instrumentModel: string;
  university: string;
  laboratory: string;
  dataCollectionSoftware: string;
  dataCollectionSoftwareVersion: string;
  postProcessingSoftware: string;
  postProcessingSoftwareVersion: string;
  filamentType: string;
  instrumentNotes: string;
  // Instrument Settings fields
  accelerationVoltage: string;
  beamCurrent: string;
  spotSize: string;
  aperture: string;
  cameraLength: string;
  cameraBinning: string;
  dwellTime: string;
  analysisDwellTime: string;
  analysisDwellTimeUnit: string;
  backgroundDwellTime: string;
  backgroundDwellTimeUnit: string;
  workingDistance: string;
  instrumentPurged: string;
  instrumentPurgedGasType: string;
  instrumentPurgedGasOtherType: string;
  environmentPurged: string;
  environmentPurgedGasType: string;
  environmentPurgedGasOtherType: string;
  scanTime: string;
  resolution: string;
  spectralResolution: string;
  wavenumberRange: string;
  averaging: string;
  excitationWavelength: string;
  laserPower: string;
  diffractionGrating: string;
  integrationTime: string;
  objective: string;
  calibration: string;
  cantileverStiffness: string;
  tipDiameter: string;
  operatingFrequency: string;
  scanDimensions: string;
  scanArea: string;
  spatialResolution: string;
  temperatureOfRoom: string;
  relativeHumidity: string;
  sampleTemperature: string;
  stepSize: string;
  backgroundCorrectionTechnique: string;
  deadTime: string;
  energyLoss: string;
  backgroundComposition: string;
  otherBackgroundComposition: string;
  clColor: string;
  rgbCheck: string[];
  atomicMode: string;
  backgroundCorrectionFrequencyAndNotes: string;
  notesOnPostProcessing: string;
  calibrationStandardNotes: string;
  notesOnCrystalStructuresUsed: string;
}

interface Detector {
  type: string;
  make: string;
  model: string;
}

const initialFormData: MicrographFormData = {
  micrographFilePath: '',
  micrographFileName: '',
  micrographWidth: 0,
  micrographHeight: 0,
  micrographName: '',
  micrographPolished: false,
  micrographPolishDescription: '',
  micrographNotes: '',
  // Orientation initial values
  orientationMethod: 'unoriented',
  topTrend: '',
  topPlunge: '',
  topReferenceCorner: 'left',
  sideTrend: '',
  sidePlunge: '',
  sideReferenceCorner: 'top',
  trendPlungeStrike: '',
  trendPlungeDip: '',
  fabricReference: 'xz',
  fabricStrike: '',
  fabricDip: '',
  fabricTrend: '',
  fabricPlunge: '',
  fabricRake: '',
  lookDirection: 'down',
  // Scale initial values
  scaleMethod: 'Trace Scale Bar',
  scaleBarLineStart: null,
  scaleBarLineEnd: null,
  scaleBarLineLengthPixels: '',
  scaleBarPhysicalLength: '',
  scaleBarUnits: 'μm',
  pixels: '',
  physicalLength: '',
  pixelUnits: 'μm',
  imageWidthPhysical: '',
  imageHeightPhysical: '',
  sizeUnits: 'μm',
  // Location initial values (for associated micrographs)
  locationMethod: 'Locate as a scaled rectangle',
  offsetInParent: {
    X: 0,
    Y: 0,
  },
  rotationAngle: 0,
  scaleX: 1,
  scaleY: 1,
  opacity: 1,
  copySourceMicrographId: '',
  scaleSourceId: '',
  // Affine transform fields (for 3-Point Registration)
  affineMatrix: null,
  affineControlPoints: null,
  affineBoundsOffset: null,
  affineTransformedWidth: null,
  affineTransformedHeight: null,
  affineTileHash: null,
  autoPlacement: null,
  // Scale method will be set based on location method (defaults to 'Trace Scale Bar' initially)
  instrumentType: '',
  otherInstrumentType: '',
  dataType: '',
  imageType: '',
  instrumentBrand: '',
  instrumentModel: '',
  university: '',
  laboratory: '',
  dataCollectionSoftware: '',
  dataCollectionSoftwareVersion: '',
  postProcessingSoftware: '',
  postProcessingSoftwareVersion: '',
  filamentType: '',
  instrumentNotes: '',
  accelerationVoltage: '',
  beamCurrent: '',
  spotSize: '',
  aperture: '',
  cameraLength: '',
  cameraBinning: '',
  dwellTime: '',
  analysisDwellTime: '',
  analysisDwellTimeUnit: 's',
  backgroundDwellTime: '',
  backgroundDwellTimeUnit: 's',
  workingDistance: '',
  instrumentPurged: '',
  instrumentPurgedGasType: '',
  instrumentPurgedGasOtherType: '',
  environmentPurged: '',
  environmentPurgedGasType: '',
  environmentPurgedGasOtherType: '',
  scanTime: '',
  resolution: '',
  spectralResolution: '',
  wavenumberRange: '',
  averaging: '',
  excitationWavelength: '',
  laserPower: '',
  diffractionGrating: '',
  integrationTime: '',
  objective: '',
  calibration: '',
  cantileverStiffness: '',
  tipDiameter: '',
  operatingFrequency: '',
  scanDimensions: '',
  scanArea: '',
  spatialResolution: '',
  temperatureOfRoom: '',
  relativeHumidity: '',
  sampleTemperature: '',
  stepSize: '',
  backgroundCorrectionTechnique: '',
  deadTime: '',
  energyLoss: '',
  backgroundComposition: '',
  otherBackgroundComposition: '',
  clColor: '',
  rgbCheck: [],
  atomicMode: '',
  backgroundCorrectionFrequencyAndNotes: '',
  notesOnPostProcessing: '',
  calibrationStandardNotes: '',
  notesOnCrystalStructuresUsed: '',
};

// Step IDs for the wizard - using IDs instead of indices for clarity
type StepId =
  | 'load'
  | 'image-rotation'     // Both flows - destructive pixel rotation, import-time only
  | 'instrument-info'
  | 'instrument-data'
  | 'instrument-settings'
  | 'metadata'
  | 'orientation'        // Reference only
  | 'scale-method'       // Reference only
  | 'scale-input'        // Reference only (Trace Scale Bar, Pixel Factor, or Width/Height)
  | 'location-method'    // Associated only
  | 'assoc-scale-method' // Associated only
  | 'location-placement'; // Associated only

interface StepConfig {
  id: StepId;
  label: string;
}

export const NewMicrographDialog: React.FC<NewMicrographDialogProps> = ({
  isOpen,
  onClose,
  sampleId,
  parentMicrographId,
  initialMosaic = null,
}) => {
  const [activeStep, setActiveStep] = useState(0);
  const [formData, setFormData] = useState<MicrographFormData>(initialFormData);
  const [showPeriodicTable, setShowPeriodicTable] = useState(false);
  const [showInstrumentDatabase, setShowInstrumentDatabase] = useState(false);
  const [showAffineRegistration, setShowAffineRegistration] = useState(false);
  const [detectors, setDetectors] = useState<Detector[]>([{ type: '', make: '', model: '' }]);
  const [micrographPreviewUrl, setMicrographPreviewUrl] = useState<string>('');
  const [thumbnailUrl, setThumbnailUrl] = useState<string>('');
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [canvasTool, setCanvasTool] = useState<Tool>('pointer');
  // Import-time image rotation & flip. pendingOrientation is preview-only
  // (CSS transform); the pixels are transformed once, when the user leaves
  // the image-rotation step. appliedOrientation is the cumulative transform
  // already baked into the scratch pixels — needed so an XPL image added
  // later receives the same rotation/flip.
  const [pendingOrientation, setPendingOrientation] = useState<Orientation>(IDENTITY_ORIENTATION);
  const [appliedOrientation, setAppliedOrientation] = useState<Orientation>(IDENTITY_ORIENTATION);
  const [isRotating, setIsRotating] = useState(false);
  // Guard against duplicate/concurrent submissions of the wizard. The ref is the
  // source of truth for correctness: it updates synchronously, so a rapid
  // double-click on Finish cannot start a second interleaved creation (which
  // previously produced an image-less "ghost" micrograph plus a scratch-move
  // ENOENT, because the first run had already consumed the scratch files).
  // isCreating only drives the button's disabled state / label for feedback.
  const isFinishingRef = useRef(false);
  const [isCreating, setIsCreating] = useState(false);
  const canvasRef = useRef<ScaleBarCanvasRef>(null);

  // State for corresponding cross-polarized (XPL) image
  const [xplFilePath, setXplFilePath] = useState<string | null>(null);
  const [xplFileName, setXplFileName] = useState<string | null>(null);
  const [_xplWidth, setXplWidth] = useState<number | null>(null);
  const [_xplHeight, setXplHeight] = useState<number | null>(null);
  const [xplScratchIdentifier, setXplScratchIdentifier] = useState<string | null>(null);
  const [isLoadingXpl, setIsLoadingXpl] = useState(false);
  // Note: _xplWidth and _xplHeight are stored for future use (e.g., validation display)
  void _xplWidth;
  void _xplHeight;

  // Determine if this is an associated micrograph (has a parent) or reference (no parent)
  const isAssociated = parentMicrographId !== null;

  // On a PPL/XPL pair the placement screens start on the half that shows this image's kind of
  // view (an XPL image opens on the XPL); set when the type is picked, the switch stays the user's
  useEffect(() => {
    if (isOpen && parentMicrographId) showMatchingHalf(parentMicrographId, formData.imageType);
  }, [isOpen, parentMicrographId, formData.imageType]);

  // Get project from store to access existing micrographs
  const project = useAppStore((state) => state.project);

  // Get all micrographs in the project for "Load Metadata from Previous Image" dropdown
  const existingMicrographs = useMemo((): MicrographMetadata[] => {
    if (!project) return [];

    const micrographs: MicrographMetadata[] = [];
    for (const dataset of project.datasets || []) {
      for (const sample of dataset.samples || []) {
        for (const micro of sample.micrographs || []) {
          // Only include micrographs that have instrument data
          if (micro.instrument?.instrumentType) {
            micrographs.push(micro);
          }
        }
      }
    }
    return micrographs;
  }, [project]);

  // Normalize legacy imageType values to match current dropdown options
  const normalizeImageType = (imageType: string): string => {
    // Map legacy values to current dropdown values
    const imageTypeMap: { [key: string]: string } = {
      'Secondary Electron Image (SE)': 'Secondary Electron (SE)',
      'Backscatter Electron Image (BSE)': 'Backscatter Electron (BSE)',
      'Forescatter Electron Image (FSE)': 'Forescatter Electron (FSE)',
      // Add more mappings as needed for other legacy values
    };
    return imageTypeMap[imageType] || imageType;
  };

  // Handler to copy metadata from an existing micrograph
  const handleCopyFromExisting = (micrographId: string) => {
    const sourceMicro = existingMicrographs.find((m) => m.id === micrographId);
    if (!sourceMicro || !sourceMicro.instrument) return;

    const inst = sourceMicro.instrument;
    // LEGACY COMPATIBILITY:
    // - instrument.dataType: The "Data Type" dropdown value (for TEM/STEM/SEM/Microprobe)
    // - micrograph.imageType: The final "Image Type" value (either from secondary dropdown or same as dataType)
    // For Optical/Scanner/FTIR/Raman/AFM, only imageType is used (dataType is empty)
    const sourceDataType = inst.dataType || '';
    const sourceImageType = normalizeImageType(sourceMicro.imageType || '');

    // Copy all instrument-related fields
    // First set instrumentType and other non-dependent fields
    setFormData((prev) => ({
      ...prev,
      instrumentType: inst.instrumentType || '',
      otherInstrumentType: inst.otherInstrumentType || '',
      // dataType and imageType set separately via setTimeout to allow dropdowns to populate
      instrumentBrand: inst.instrumentBrand || '',
      instrumentModel: inst.instrumentModel || '',
      university: inst.university || '',
      laboratory: inst.laboratory || '',
      dataCollectionSoftware: inst.dataCollectionSoftware || '',
      dataCollectionSoftwareVersion: inst.dataCollectionSoftwareVersion || '',
      postProcessingSoftware: inst.postProcessingSoftware || '',
      postProcessingSoftwareVersion: inst.postProcessingSoftwareVersion || '',
      filamentType: inst.filamentType || '',
      instrumentNotes: inst.instrumentNotes || '',
      // Instrument settings
      accelerationVoltage: inst.accelerationVoltage?.toString() || '',
      beamCurrent: inst.beamCurrent?.toString() || '',
      spotSize: inst.spotSize?.toString() || '',
      aperture: inst.aperture?.toString() || '',
      cameraLength: inst.cameraLength?.toString() || '',
      cameraBinning: inst.cameraBinning || '',
      dwellTime: inst.dwellTime?.toString() || '',
      analysisDwellTime: inst.analysisDwellTime?.toString() || '',
      backgroundDwellTime: inst.backgroundDwellTime?.toString() || '',
      workingDistance: inst.workingDistance?.toString() || '',
      instrumentPurged: inst.instrumentPurged ? 'Yes' : inst.instrumentPurged === false ? 'No' : '',
      instrumentPurgedGasType: inst.instrumentPurgedGasType || '',
      environmentPurged: inst.environmentPurged
        ? 'Yes'
        : inst.environmentPurged === false
        ? 'No'
        : '',
      environmentPurgedGasType: inst.environmentPurgedGasType || '',
      scanTime: inst.scanTime?.toString() || '',
      resolution: inst.resolution?.toString() || '',
      spectralResolution: inst.spectralResolution?.toString() || '',
      wavenumberRange: inst.wavenumberRange || '',
      averaging: inst.averaging || '',
      excitationWavelength: inst.excitationWavelength?.toString() || '',
      laserPower: inst.laserPower?.toString() || '',
      diffractionGrating: inst.diffractionGrating?.toString() || '',
      integrationTime: inst.integrationTime?.toString() || '',
      objective: inst.objective?.toString() || '',
      calibration: inst.calibration || '',
      cantileverStiffness: inst.cantileverStiffness?.toString() || '',
      tipDiameter: inst.tipDiameter?.toString() || '',
      operatingFrequency: inst.operatingFrequency?.toString() || '',
      scanDimensions: inst.scanDimensions || '',
      scanArea: inst.scanArea || '',
      spatialResolution: inst.spatialResolution?.toString() || '',
      temperatureOfRoom: inst.temperatureOfRoom?.toString() || '',
      relativeHumidity: inst.relativeHumidity?.toString() || '',
      sampleTemperature: inst.sampleTemperature?.toString() || '',
      stepSize: inst.stepSize?.toString() || '',
      backgroundCorrectionTechnique: inst.backgroundCorrectionTechnique || '',
      deadTime: inst.deadTime?.toString() || '',
      energyLoss: inst.energyLoss || '',
      backgroundComposition: inst.backgroundComposition || '',
      clColor: inst.color || '',
      atomicMode: inst.atomicMode || '',
      backgroundCorrectionFrequencyAndNotes: inst.backgroundCorrectionFrequencyAndNotes || '',
      notesOnPostProcessing: inst.notesOnPostProcessing || '',
      calibrationStandardNotes: inst.calibrationStandardNotes || '',
      notesOnCrystalStructuresUsed: inst.notesOnCrystalStructuresUsed || '',
    }));

    // Copy detectors if present
    if (inst.instrumentDetectors && inst.instrumentDetectors.length > 0) {
      setDetectors(
        inst.instrumentDetectors.map((d) => ({
          type: d.detectorType || '',
          make: d.detectorMake || '',
          model: d.detectorModel || '',
        }))
      );
    }

    // Set dataType and imageType after a short delay to allow dropdowns to populate
    // based on the newly set instrumentType
    setTimeout(() => {
      // First set dataType (for TEM/STEM/SEM/Microprobe instruments)
      if (sourceDataType) {
        setFormData((prev) => ({ ...prev, dataType: sourceDataType }));
      }
      // Then set imageType after another delay to allow imageType dropdown to populate
      // based on the selected dataType
      setTimeout(() => {
        if (sourceImageType) {
          setFormData((prev) => ({ ...prev, imageType: sourceImageType }));
        }
      }, 50);
    }, 50);

    console.log('[NewMicrographDialog] Copied metadata from micrograph:', sourceMicro.name);
  };

  const shouldShowInstrumentSettings = () => {
    return (
      formData.instrumentType &&
      !['Optical Microscopy', 'Scanner', 'Other'].includes(formData.instrumentType)
    );
  };

  // Build steps array dynamically based on current state
  const steps: StepConfig[] = useMemo(() => {
    const stepList: StepConfig[] = [];

    // Step 1: Load image (always)
    stepList.push({
      id: 'load',
      label: isAssociated ? 'Load Associated Micrograph' : 'Load Reference Micrograph',
    });

    // Step 2: Image rotation (always) - destructive 90° pixel rotation, import-time only.
    // Distinct from the 'orientation' step, which is geological orientation metadata.
    stepList.push({ id: 'image-rotation', label: 'Image Rotation' });

    // Step 3: Instrument info (always)
    stepList.push({ id: 'instrument-info', label: 'Instrument & Image Information' });

    // Step 3: Instrument data (always)
    stepList.push({ id: 'instrument-data', label: 'Instrument Data' });

    // Step 4: Instrument settings (conditional - only for non-optical instruments)
    if (shouldShowInstrumentSettings()) {
      stepList.push({ id: 'instrument-settings', label: 'Instrument Settings' });
    }

    // Step 5: Metadata (always)
    stepList.push({ id: 'metadata', label: 'Micrograph Metadata' });

    if (isAssociated) {
      // Associated micrograph flow. "Copy from existing micrograph" takes location
      // and scale from a sibling, and "Same area as parent" covers the parent
      // exactly, so the wizard ends on the Location Method step.
      stepList.push({ id: 'location-method', label: 'Location Method' });
      if (formData.locationMethod !== 'Copy from existing micrograph' && formData.locationMethod !== 'Same area as parent') {
        stepList.push({ id: 'assoc-scale-method', label: 'Scale Method' });
        stepList.push({ id: 'location-placement', label: 'Micrograph Location & Scale' });
      }
    } else {
      // Reference micrograph flow
      stepList.push({ id: 'orientation', label: 'Micrograph Orientation' });
      stepList.push({ id: 'scale-method', label: 'Set Micrograph Scale' });
      stepList.push({ id: 'scale-input', label: 'Scale Input' });
    }

    return stepList;
  }, [isAssociated, formData.instrumentType, formData.locationMethod]);

  // Get current step config
  const currentStepConfig = steps[activeStep] || steps[0];
  const currentStepId = currentStepConfig?.id;

  const updateField = (
    field: keyof MicrographFormData,
    value: string | string[] | boolean | number
  ) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
  };

  // Auto-set imageType based on dataType for certain instrument/data type combinations
  useEffect(() => {
    if (formData.instrumentType === 'Transmission Electron Microscopy (TEM)' && formData.dataType) {
      if (
        !['Electron Diffraction', 'Energy Dispersive X-ray Spectroscopy (EDS)'].includes(
          formData.dataType
        )
      ) {
        setFormData((prev) => ({ ...prev, imageType: formData.dataType }));
      }
    } else if (
      formData.instrumentType === 'Scanning Transmission Electron Microscopy (STEM)' &&
      formData.dataType
    ) {
      if (
        !['Energy Dispersive X-ray Spectroscopy (EDS)', 'Cathodoluminescence (CL)'].includes(
          formData.dataType
        )
      ) {
        setFormData((prev) => ({ ...prev, imageType: formData.dataType }));
      }
    } else if (
      formData.instrumentType === 'Scanning Electron Microscopy (SEM)' &&
      formData.dataType
    ) {
      if (
        ![
          'Electron Backscatter Diffraction (EBSD)',
          'Energy Dispersive X-ray Spectroscopy (EDS)',
          'Wavelength-dispersive X-ray spectroscopy (WDS)',
          'Cathodoluminescence (CL)',
        ].includes(formData.dataType)
      ) {
        setFormData((prev) => ({ ...prev, imageType: formData.dataType }));
      }
    } else if (formData.instrumentType === 'Electron Microprobe' && formData.dataType) {
      if (
        ![
          'Energy Dispersive X-ray Spectroscopy (EDS)',
          'Wavelength-dispersive X-ray spectroscopy (WDS)',
          'Cathodoluminescence (CL)',
        ].includes(formData.dataType)
      ) {
        setFormData((prev) => ({ ...prev, imageType: formData.dataType }));
      }
    }
  }, [formData.instrumentType, formData.dataType]);

  // Reset canvas tool to 'pointer' when entering the scale bar step
  useEffect(() => {
    if (currentStepId === 'scale-input' && formData.scaleMethod === 'Trace Scale Bar') {
      setCanvasTool('pointer');
    }
  }, [currentStepId, formData.scaleMethod]);

  // Reset rotation/flip state when a new micrograph file is selected
  useEffect(() => {
    setPendingOrientation(IDENTITY_ORIENTATION);
    setAppliedOrientation(IDENTITY_ORIENTATION);
  }, [formData.micrographFilePath]);

  const [scratchIdentifier, setScratchIdentifier] = useState<string | null>(null);
  const [conversionProgress, setConversionProgress] = useState<{
    stage: string;
    percent: number;
  } | null>(null);

  // A mosaic from the Image Stitcher that is this dialog's image (a lossless file in the scratch
  // folder). Kept until the dialog finishes or is cancelled, so cancelling can still save it.
  const [mosaic, setMosaic] = useState<StitchedMosaic | null>(null);
  const [showStitcher, setShowStitcher] = useState(false);
  const [confirmDiscardMosaic, setConfirmDiscardMosaic] = useState(false);
  /** While Finish adds the mosaic's original images: how many are ready */
  const [originalsProgress, setOriginalsProgress] = useState<{ done: number; total: number } | null>(null);

  const discardMosaicFile = (which: StitchedMosaic | null) => {
    if (!which) return;
    window.api?.stitch
      .discardHanded(which.path)
      .catch((err) => console.error('[NewMicrographDialog] Error removing the mosaic file:', err));
  };

  const handleBrowseImage = async () => {
    if (window.api && window.api.openTiffDialog) {
      try {
        const filePath = await window.api.openTiffDialog();
        if (filePath) await loadChosenImage(filePath, null);
      } catch (error) {
        console.error('Error selecting image:', error);
      }
    }
  };

  // Takes an image file as this micrograph's image: a file the user browsed to, or a mosaic
  // from the Image Stitcher (fromStitcher; its name and scale come with it).
  const loadChosenImage = async (filePath: string, fromStitcher: StitchedMosaic | null) => {
    if (window.api) {
      try {
        {
          // Validate the file is readable and has a recognized image format
          const [validation] = await window.api.validateImageFiles([filePath]);
          if (!validation?.valid) {
            alert(validation?.error || 'The selected file could not be read. If it is stored in cloud storage, please download it locally first.');
            return;
          }

          const fileName = filePath.split(/[\\/]/).pop() || '';
          // Extract name without extension for micrograph name (matching legacy behavior)
          const nameWithoutExt = fileName.substring(0, fileName.lastIndexOf('.')) || fileName;

          console.log('[NewMicrographDialog] Selected file:', filePath);

          // The image chosen before is replaced
          const previousScratch = scratchIdentifier;
          const previousMosaic = mosaic;

          // Convert to JPEG in scratch space IMMEDIATELY
          setIsLoadingPreview(true);
          setConversionProgress({ stage: 'reading', percent: 10 });

          try {
            // Listen for progress updates
            if (window.api.onConversionProgress) {
              window.api.onConversionProgress((progress: { stage: string; percent: number }) => {
                setConversionProgress(progress);
              });
            }

            // Convert TIFF to JPEG in scratch space (never loads full TIFF into memory)
            console.log('[NewMicrographDialog] Converting to scratch JPEG...');
            const conversionResult = await window.api.convertToScratchJPEG(filePath);

            console.log('[NewMicrographDialog] Conversion complete:', conversionResult);

            // Store scratch identifier for later cleanup or move
            setScratchIdentifier(conversionResult.identifier);
            if (previousScratch && previousScratch !== conversionResult.identifier) {
              window.api
                .deleteScratchImage(previousScratch)
                .catch((err) => console.error('[NewMicrographDialog] Error cleaning up the replaced scratch image:', err));
            }
            if (previousMosaic && previousMosaic.path !== fromStitcher?.path) discardMosaicFile(previousMosaic);
            setMosaic(fromStitcher);

            // Now load the JPEG from scratch space (much smaller, much faster)
            console.log('[NewMicrographDialog] Loading tiles from scratch JPEG...');
            const result = await window.api.loadImageWithTiles(conversionResult.scratchPath);

            // Load medium resolution (2048px) for better quality in scale bar tracing
            const mediumDataUrl = await window.api.loadMedium(result.hash);
            setMicrographPreviewUrl(mediumDataUrl);

            // Load thumbnail (512px) for header preview display
            const thumbDataUrl = await window.api.loadThumbnail(result.hash);
            setThumbnailUrl(thumbDataUrl);

            // Update form data with image dimensions and file info
            setFormData((prev) => ({
              ...prev,
              micrographFilePath: conversionResult.scratchPath, // Use scratch path now
              micrographFileName: fileName,
              micrographName: prev.micrographName || fromStitcher?.name || nameWithoutExt,
              micrographWidth: conversionResult.jpegWidth,
              micrographHeight: conversionResult.jpegHeight,
              // The scale given in the stitcher arrives filled in (Pixel Conversion Factor).
              // An associated micrograph chooses its scale method after its location method,
              // so only the numbers are filled in there.
              ...(fromStitcher?.scale
                ? {
                    ...(isAssociated ? {} : { scaleMethod: 'Pixel Conversion Factor' as const }),
                    pixels: String(Number(fromStitcher.scale.pixelsPerUnit.toPrecision(6))),
                    physicalLength: '1',
                    pixelUnits: fromStitcher.scale.unit,
                  }
                : {}),
            }));

            // Clear any previously selected XPL image (dimensions may no longer match)
            if (xplScratchIdentifier && window.api?.deleteScratchImage) {
              window.api
                .deleteScratchImage(xplScratchIdentifier)
                .catch((err) =>
                  console.error('[NewMicrographDialog] Error cleaning up old XPL scratch:', err)
                );
            }
            setXplFilePath(null);
            setXplFileName(null);
            setXplWidth(null);
            setXplHeight(null);
            setXplScratchIdentifier(null);

            setConversionProgress(null);
          } catch (error) {
            console.error('[NewMicrographDialog] Failed to convert/load image:', error);
            alert(`Error loading image: ${describeImageLoadError(error)}`);
            setConversionProgress(null);
            // A mosaic that could not be loaded is not this dialog's image: its file goes
            if (fromStitcher) discardMosaicFile(fromStitcher);
          } finally {
            setIsLoadingPreview(false);
          }
        }
      } catch (error) {
        console.error('Error selecting image:', error);
      }
    }
  };

  // Opened with a mosaic (Tools > Image Stitcher..., "Add to the project"): it is the image
  const loadedInitialMosaic = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen || !initialMosaic || loadedInitialMosaic.current === initialMosaic.path) return;
    loadedInitialMosaic.current = initialMosaic.path;
    void loadChosenImage(initialMosaic.path, initialMosaic);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialMosaic]);

  // Handle adding a corresponding cross-polarized (XPL) image
  const handleAddXplImage = async () => {
    if (!window.api?.openTiffDialog || !window.api?.convertToScratchJPEG) {
      console.error('[NewMicrographDialog] API not available for XPL image selection');
      return;
    }

    try {
      const filePath = await window.api.openTiffDialog();
      if (!filePath) return;

      // Validate the file is readable and has a recognized image format
      const [validation] = await window.api.validateImageFiles([filePath]);
      if (!validation?.valid) {
        alert(validation?.error || 'The selected file could not be read. If it is stored in cloud storage, please download it locally first.');
        return;
      }

      const fileName = filePath.split(/[\\/]/).pop() || '';
      console.log('[NewMicrographDialog] Selected XPL file:', filePath);

      setIsLoadingXpl(true);

      // Convert to JPEG in scratch space to get dimensions
      const conversionResult = await window.api.convertToScratchJPEG(filePath);

      console.log('[NewMicrographDialog] XPL conversion complete:', conversionResult);

      // The main image's pixels already carry any rotation/flip applied on
      // the Image Rotation step; the sibling comes off the instrument in the
      // same raw orientation, so give it the same transform before comparing
      // dims.
      let xplWidth = conversionResult.jpegWidth;
      let xplHeight = conversionResult.jpegHeight;
      if (!isIdentityOrientation(appliedOrientation)) {
        try {
          const rotateResult = await window.api.rotateImage(
            conversionResult.scratchPath,
            appliedOrientation.rotation,
            appliedOrientation.flip
          );
          xplWidth = rotateResult.width;
          xplHeight = rotateResult.height;
        } catch (rotateError) {
          console.error('[NewMicrographDialog] Error rotating XPL image:', rotateError);
          if (window.api.deleteScratchImage) {
            await window.api.deleteScratchImage(conversionResult.identifier);
          }
          alert(
            `Error rotating the image to match: ${rotateError instanceof Error ? rotateError.message : 'Unknown error'}`
          );
          setIsLoadingXpl(false);
          return;
        }
      }

      // Validate dimensions match the main image
      const sibLabel = partnerRole(formData.imageType);
      const srcLabel = sibLabel === 'XPL' ? 'PPL' : 'XPL';
      if (xplWidth !== formData.micrographWidth || xplHeight !== formData.micrographHeight) {
        alert(
          `The ${sibLabel} image dimensions (${xplWidth} x ${xplHeight}) ` +
            `do not match the ${srcLabel} image dimensions (${formData.micrographWidth} x ${formData.micrographHeight}).\n\n` +
            `Both images must have the same pixel dimensions.`
        );
        // Clean up the scratch file
        if (window.api.deleteScratchImage) {
          await window.api.deleteScratchImage(conversionResult.identifier);
        }
        setIsLoadingXpl(false);
        return;
      }

      // Dimensions match - store the XPL image info
      setXplFilePath(conversionResult.scratchPath);
      setXplFileName(fileName);
      setXplWidth(xplWidth);
      setXplHeight(xplHeight);
      setXplScratchIdentifier(conversionResult.identifier);

      console.log('[NewMicrographDialog] Sibling image added successfully');
    } catch (error) {
      console.error('[NewMicrographDialog] Error adding sibling image:', error);
      const errSibLabel = partnerRole(formData.imageType);
      alert(`Error loading ${errSibLabel} image: ${describeImageLoadError(error)}`);
    } finally {
      setIsLoadingXpl(false);
    }
  };

  // Apply the pending rotation/flip to the scratch image pixels. Called when
  // leaving the image-rotation step; the preview up to that point is CSS-only
  // so the scratch file is re-encoded at most once per pass through the step.
  const applyPendingRotation = async (): Promise<boolean> => {
    const api = window.api;
    if (!api || !formData.micrographFilePath || isIdentityOrientation(pendingOrientation)) {
      return true;
    }

    setIsRotating(true);
    try {
      const result = await api.rotateImage(
        formData.micrographFilePath,
        pendingOrientation.rotation,
        pendingOrientation.flip
      );

      // Reload through the tile system and refresh both previews
      const tileData = await api.loadImageWithTiles(formData.micrographFilePath);
      if (tileData) {
        const mediumDataUrl = await api.loadMedium(tileData.hash);
        if (mediumDataUrl) {
          setMicrographPreviewUrl(mediumDataUrl);
        }
        const thumbnailDataUrl = await api.loadThumbnail(tileData.hash);
        if (thumbnailDataUrl) {
          setThumbnailUrl(thumbnailDataUrl);
        }
      }

      // A sibling XPL image can only exist here via Back-navigation from the
      // instrument step; keep the pair in lockstep by transforming it identically.
      if (xplFilePath) {
        const xplResult = await api.rotateImage(
          xplFilePath,
          pendingOrientation.rotation,
          pendingOrientation.flip
        );
        setXplWidth(xplResult.width);
        setXplHeight(xplResult.height);
      }

      // Update dimensions and clear any state expressed in the old pixel space:
      // a traced scale bar line, a rectangle placement offset, and 3-point affine
      // registration (its tiles were baked from the pre-rotation scratch pixels).
      setFormData((prev) => ({
        ...prev,
        micrographWidth: result.width,
        micrographHeight: result.height,
        scaleBarLineStart: null,
        scaleBarLineEnd: null,
        scaleBarLineLengthPixels: '',
        offsetInParent: { X: 0, Y: 0 },
        affineMatrix: null,
        affineControlPoints: null,
        affineBoundsOffset: null,
        affineTransformedWidth: null,
        affineTransformedHeight: null,
        affineTileHash: null,
        autoPlacement: null,
      }));

      setAppliedOrientation((prev) => composeOrientations(prev, pendingOrientation));
      setPendingOrientation(IDENTITY_ORIENTATION);
      return true;
    } catch (error) {
      console.error('[NewMicrographDialog] Error rotating image:', error);
      alert(`Error rotating image: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return false;
    } finally {
      setIsRotating(false);
    }
  };

  const skipsScaleMethod = (method: MicrographFormData['locationMethod']) =>
    method === '3-Point Registration' || method === 'Place automatically on parent';

  const handleNext = async () => {
    // Leaving the rotation step commits any pending rotation to the pixels
    if (currentStepId === 'image-rotation') {
      const ok = await applyPendingRotation();
      if (!ok) return; // Stay on the step; pending rotation is preserved
    }
    // Skip the scale method step for 3-Point Registration and automatic placement: the
    // placement itself gives the scale
    if (currentStepId === 'location-method' && skipsScaleMethod(formData.locationMethod)) {
      // Find the index of 'location-placement' step and jump directly to it
      const placementStepIndex = steps.findIndex((s) => s.id === 'location-placement');
      if (placementStepIndex > 0) {
        setActiveStep(placementStepIndex);
        return;
      }
    }
    setActiveStep((prevActiveStep) => prevActiveStep + 1);
  };

  const handleBack = () => {
    // When on location-placement with 3-Point Registration, go back to location-method (skip scale method)
    if (currentStepId === 'location-placement' && skipsScaleMethod(formData.locationMethod)) {
      const locationMethodIndex = steps.findIndex((s) => s.id === 'location-method');
      if (locationMethodIndex >= 0) {
        setActiveStep(locationMethodIndex);
        return;
      }
    }
    setActiveStep((prevActiveStep) => prevActiveStep - 1);
  };

  const handleCancel = async () => {
    // Clean up scratch file if exists
    if (scratchIdentifier && window.api) {
      try {
        console.log('[NewMicrographDialog] Cleaning up scratch file:', scratchIdentifier);
        await window.api.deleteScratchImage(scratchIdentifier);
      } catch (error) {
        console.error('[NewMicrographDialog] Error cleaning up scratch file:', error);
      }
    }

    // Clean up XPL scratch file if exists
    if (xplScratchIdentifier && window.api) {
      try {
        console.log('[NewMicrographDialog] Cleaning up XPL scratch file:', xplScratchIdentifier);
        await window.api.deleteScratchImage(xplScratchIdentifier);
      } catch (error) {
        console.error('[NewMicrographDialog] Error cleaning up XPL scratch file:', error);
      }
    }

    // The mosaic's lossless file is no longer needed (the micrograph has its image, or the
    // user discarded it)
    discardMosaicFile(mosaic);
    setMosaic(null);
    setOriginalsProgress(null);
    setConfirmDiscardMosaic(false);
    setShowStitcher(false);

    setFormData(initialFormData);
    setActiveStep(0);
    setDetectors([]);
    setScratchIdentifier(null);
    setConversionProgress(null);
    setPendingOrientation(IDENTITY_ORIENTATION);
    setAppliedOrientation(IDENTITY_ORIENTATION);
    setMicrographPreviewUrl('');
    setThumbnailUrl('');
    // Reset XPL state
    setXplFilePath(null);
    setXplFileName(null);
    setXplWidth(null);
    setXplHeight(null);
    setXplScratchIdentifier(null);
    onClose();
  };

  // Cancel by the user: a mosaic took minutes to make, so ask before it is lost
  const requestCancel = () => {
    if (mosaic && !isFinishingRef.current) {
      setConfirmDiscardMosaic(true);
      return;
    }
    void handleCancel();
  };

  const runFinish = async () => {
    // For associated micrographs, we need to find the sampleId from the parent micrograph
    let targetSampleId = sampleId;

    if (isAssociated && parentMicrographId) {
      // Find which sample contains the parent micrograph by searching the project directly
      const project = useAppStore.getState().project;

      if (!project) {
        console.error('Cannot create associated micrograph: no active project');
        alert('Error: No active project found. Please try again.');
        return;
      }

      console.log('[NewMicrographDialog] Looking for parent micrograph:', parentMicrographId);

      let foundParent = false;
      outer: for (const dataset of project.datasets || []) {
        for (const sample of dataset.samples || []) {
          if (sample.micrographs?.some((m) => m.id === parentMicrographId)) {
            targetSampleId = sample.id;
            foundParent = true;
            console.log('[NewMicrographDialog] Found parent in sample:', sample.id);
            break outer;
          }
        }
      }

      if (!foundParent || !targetSampleId) {
        console.error(
          'Cannot create associated micrograph: parent micrograph not found in project'
        );
        console.error('Parent ID:', parentMicrographId);
        console.error('Project structure:', JSON.stringify(project, null, 2));
        alert('Error: Parent micrograph not found. Please try again.');
        return;
      }
    }

    if (!targetSampleId) {
      console.error('Cannot create micrograph: sampleId is required');
      return;
    }

    // Get project ID from store
    const projectId = useAppStore.getState().project?.id;
    if (!projectId) {
      console.error('Cannot create micrograph: project ID not found');
      alert('Error: No active project found. Please create a project first.');
      return;
    }

    // Calculate scale in pixels per centimeter (legacy format)
    let scalePixelsPerCentimeter = 100; // Default fallback

    // Reference micrograph scale methods
    if (
      formData.scaleMethod === 'Trace Scale Bar' &&
      formData.scaleBarLineLengthPixels &&
      formData.scaleBarPhysicalLength
    ) {
      const lineLengthPixels = parseFloat(formData.scaleBarLineLengthPixels);
      const physicalLength = parseFloat(formData.scaleBarPhysicalLength);
      const pixelsPerUnit = lineLengthPixels / physicalLength;
      const conversionToCm: { [key: string]: number } = {
        μm: 10000,
        mm: 10,
        cm: 1,
        m: 0.01,
        inches: 0.393701,
      };
      scalePixelsPerCentimeter = pixelsPerUnit * (conversionToCm[formData.scaleBarUnits] || 1);
    } else if (
      formData.scaleMethod === 'Pixel Conversion Factor' &&
      formData.pixels &&
      formData.physicalLength
    ) {
      const pixels = parseFloat(formData.pixels);
      const physicalLength = parseFloat(formData.physicalLength);
      const pixelsPerUnit = pixels / physicalLength;
      const conversionToCm: { [key: string]: number } = {
        μm: 10000,
        mm: 10,
        cm: 1,
        m: 0.01,
        inches: 0.393701,
      };
      scalePixelsPerCentimeter = pixelsPerUnit * (conversionToCm[formData.pixelUnits] || 1);
    } else if (
      formData.scaleMethod === 'Provide Width/Height of Image' &&
      formData.imageWidthPhysical
    ) {
      const imageWidthPhysical = parseFloat(formData.imageWidthPhysical);
      const pixelsPerUnit = formData.micrographWidth / imageWidthPhysical;
      const conversionToCm: { [key: string]: number } = {
        μm: 10000,
        mm: 10,
        cm: 1,
        m: 0.01,
        inches: 0.393701,
      };
      scalePixelsPerCentimeter = pixelsPerUnit * (conversionToCm[formData.sizeUnits] || 1);
    }
    // Associated micrograph scale methods (for associated micrographs)
    else if (isAssociated && formData.scaleMethod === 'Use Same Scale as Parent') {
      // Find parent micrograph and copy its scale
      const { project } = useAppStore.getState();
      if (project?.datasets && parentMicrographId) {
        for (const dataset of project.datasets) {
          if (dataset.samples) {
            for (const sample of dataset.samples) {
              if (sample.micrographs) {
                const parentMicrograph = sample.micrographs.find(
                  (m) => m.id === parentMicrographId
                );
                if (parentMicrograph?.scalePixelsPerCentimeter) {
                  scalePixelsPerCentimeter = parentMicrograph.scalePixelsPerCentimeter;
                  console.log(
                    '[NewMicrographDialog] Copied scale from parent:',
                    scalePixelsPerCentimeter
                  );
                  break;
                }
              }
            }
          }
        }
      }
    } else if (isAssociated && formData.locationMethod === 'Place automatically on parent') {
      // A rectangle is that many times larger per pixel than its parent; an affine result's
      // real scale is set below, with the other affine placements
      const { project } = useAppStore.getState();
      const parentScale =
        (parentMicrographId ? findMicrographById(project, parentMicrographId)?.scalePixelsPerCentimeter : null) ?? 100;
      scalePixelsPerCentimeter =
        formData.autoPlacement?.kind === 'rectangle' ? parentScale / formData.autoPlacement.scale : parentScale;
    } else if (isAssociated && formData.scaleMethod === 'Stretch and Drag') {
      console.log(
        '[NewMicrographDialog] Stretch and Drag - formData.scaleX at calculation time:',
        formData.scaleX
      );
      // For Stretch and Drag, the user manually sizes the overlay to match the parent
      // The scaleX represents the SIZE relationship, not magnification
      //
      // Example: If both images have the same magnification (same px/cm):
      //   - Parent is 3500px wide showing a 70cm wide area → 50 px/cm
      //   - Child is 1395px wide showing a 27.9cm wide area → 50 px/cm (same!)
      //   - When overlaid, child appears at scaleX = 1395/3500 = 0.399
      //   - But both have the SAME scalePixelsPerCentimeter!
      //
      // The key insight: scaleX = (childWidth / childScale) / (parentWidth / parentScale)
      // Solving for childScale: childScale = parentScale * (childWidth / parentWidth) / scaleX
      //
      // But (childWidth / parentWidth) / scaleX simplifies based on the scaleX we're getting
      // which already accounts for original dimensions.
      //
      // Actually, if the user resizes to match features, they're saying "this overlay size
      // represents the correct physical relationship". The scaleX we receive is already
      // accounting for image dimensions, so:
      // Formula: childScale = parentScale (they should match if user sized correctly!)
      //
      // Wait, that's not right either. Let me reconsider...
      //
      // The scaleX we receive is: how much to scale the child's ORIGINAL dimensions
      // to match the parent's coordinate space. If scaleX = 0.3735, it means:
      // - 1 pixel on child = 0.3735 pixels on parent (in the overlay)
      // - If 1cm on parent = 500px, then 1cm on child should = 500/0.3735 = 1338px
      //
      // NO WAIT. That's backwards. Let me think about this correctly:
      //
      // If scaleX = 0.3735 (child is 37.35% size of parent in overlay)
      // And parent scale = 500 px/cm
      // And we want child scale such that physical sizes align:
      //   1cm of real world = 500px on parent
      //   When child is overlaid at 0.3735x, how many child pixels = 1cm?
      //   If child has same magnification: 1cm = 500px on child too
      //   But child is displayed at 0.3735x, so those 500px appear as 186.75px
      //
      // The user dragged the child to match. So they're saying "this size is correct"
      // If child's 500px (1cm) appears as 186.75px on parent, and parent's 1cm is 500px,
      // then child must be at 186.75/500 = 0.3735 of parent's scale? NO!
      //
      // I think the issue is: scaleX is NOT about magnification at all!
      // scaleX is purely about how much we're scaling the child IMAGE to fit the parent
      // The magnification is inherent in the images themselves.
      //
      // So if both images have the same magnification, they have the SAME scalePixelsPerCentimeter
      // regardless of scaleX!
      //
      // The user's manual sizing is implicitly defining the scale relationship by matching features.
      // We need to extract the scale from the SIZE relationship and the parent's known scale.
      //
      // Let's use: childScale = parentScale (assume same scale, since user matched features)

      const { project } = useAppStore.getState();
      if (project?.datasets && parentMicrographId && formData.scaleX) {
        for (const dataset of project.datasets) {
          if (dataset.samples) {
            for (const sample of dataset.samples) {
              if (sample.micrographs) {
                const parentMicrograph = sample.micrographs.find(
                  (m) => m.id === parentMicrographId
                );
                // Use width/height or fall back to imageWidth/imageHeight
                const parentWidth = parentMicrograph?.width || parentMicrograph?.imageWidth;
                const parentHeight = parentMicrograph?.height || parentMicrograph?.imageHeight;

                console.log('[NewMicrographDialog] Stretch and Drag - checking parent:', {
                  parentId: parentMicrographId,
                  found: !!parentMicrograph,
                  scalePixelsPerCentimeter: parentMicrograph?.scalePixelsPerCentimeter,
                  width: parentMicrograph?.width,
                  height: parentMicrograph?.height,
                  imageWidth: parentMicrograph?.imageWidth,
                  imageHeight: parentMicrograph?.imageHeight,
                  parentWidth,
                  parentHeight,
                });

                if (parentMicrograph?.scalePixelsPerCentimeter && parentWidth && parentHeight) {
                  // Simple formula: childPxPerCm = parentPxPerCm / displayScale
                  // Where displayScale is the scaleX the user set in PlacementCanvas
                  // This works because the child is rendered at its original dimensions in Konva
                  scalePixelsPerCentimeter =
                    parentMicrograph.scalePixelsPerCentimeter / formData.scaleX;

                  console.log('[NewMicrographDialog] Stretch and Drag scale calculation:', {
                    parentPxPerCm: parentMicrograph.scalePixelsPerCentimeter,
                    userScaleX: formData.scaleX,
                    calculatedChildPxPerCm: scalePixelsPerCentimeter,
                    // Verification: what display scale will AssociatedImageRenderer calculate?
                    verifyDisplayScale:
                      parentMicrograph.scalePixelsPerCentimeter / scalePixelsPerCentimeter,
                  });
                  break;
                }
              }
            }
          }
        }
      }
    } else if (
      isAssociated &&
      formData.scaleMethod === 'Trace Scale Bar and Drag' &&
      formData.scaleBarLineLengthPixels &&
      formData.scaleBarPhysicalLength
    ) {
      const lineLengthPixels = parseFloat(formData.scaleBarLineLengthPixels);
      const physicalLength = parseFloat(formData.scaleBarPhysicalLength);
      const pixelsPerUnit = lineLengthPixels / physicalLength;
      const conversionToCm: { [key: string]: number } = {
        μm: 10000,
        mm: 10,
        cm: 1,
        m: 0.01,
        inches: 0.393701,
      };
      scalePixelsPerCentimeter = pixelsPerUnit * (conversionToCm[formData.scaleBarUnits] || 1);
      console.log(
        '[NewMicrographDialog] Calculated scale from traced scale bar:',
        scalePixelsPerCentimeter
      );
    } else if (
      isAssociated &&
      (formData.scaleMethod === 'Pixel Conversion Factor' || formData.scaleMethod === 'Copy scale from an existing micrograph') &&
      formData.pixels &&
      formData.physicalLength
    ) {
      const pixels = parseFloat(formData.pixels);
      const physicalLength = parseFloat(formData.physicalLength);
      const pixelsPerUnit = pixels / physicalLength;
      const conversionToCm: { [key: string]: number } = {
        μm: 10000,
        mm: 10,
        cm: 1,
        m: 0.01,
        inches: 0.393701,
      };
      scalePixelsPerCentimeter = pixelsPerUnit * (conversionToCm[formData.pixelUnits] || 1);
      console.log(
        '[NewMicrographDialog] Calculated scale from pixel conversion factor:',
        scalePixelsPerCentimeter
      );
    } else if (
      isAssociated &&
      formData.scaleMethod === 'Provide Width/Height of Image' &&
      formData.imageWidthPhysical
    ) {
      const imageWidthPhysical = parseFloat(formData.imageWidthPhysical);
      const pixelsPerUnit = formData.micrographWidth / imageWidthPhysical;
      const conversionToCm: { [key: string]: number } = {
        μm: 10000,
        mm: 10,
        cm: 1,
        m: 0.01,
        inches: 0.393701,
      };
      scalePixelsPerCentimeter = pixelsPerUnit * (conversionToCm[formData.sizeUnits] || 1);
      console.log(
        '[NewMicrographDialog] Calculated scale from width/height:',
        scalePixelsPerCentimeter
      );
    }

    // "Copy scale from an existing micrograph": the source's px/cm exactly
    if (isAssociated && formData.scaleMethod === 'Copy scale from an existing micrograph') {
      const source = listScaleSources(useAppStore.getState().project, null).find((src) => src.id === formData.scaleSourceId);
      if (source) scalePixelsPerCentimeter = source.scale;
    }

    // "Copy from existing micrograph": location AND scale come from the sibling,
    // whatever method placed it (point, rectangle, or 3-point registration).
    const copiedPlacement = (() => {
      if (!isAssociated || formData.locationMethod !== 'Copy from existing micrograph') return null;
      const { project } = useAppStore.getState();
      const source = project ? findMicrographById(project, formData.copySourceMicrographId) : null;
      if (!source) return null;
      return computeCopiedPlacement(source, formData.micrographWidth, formData.micrographHeight);
    })();
    // Split the scale out of the copied fields so a source without one keeps the fallback
    const { scalePixelsPerCentimeter: copiedScale, ...copiedPlacementFields } =
      copiedPlacement?.metadata ?? {};
    if (typeof copiedScale === 'number') {
      scalePixelsPerCentimeter = copiedScale;
    }
    // "Same area as parent" (Peter, 2026-10-29): offset 0, rotation 0, the scale that covers the parent
    const parentAreaFields = (() => {
      if (!isAssociated || formData.locationMethod !== 'Same area as parent' || !parentMicrographId) return null;
      const { project } = useAppStore.getState();
      const parent = project ? findMicrographById(project, parentMicrographId) : null;
      return computeParentAreaPlacement(parent, formData.micrographWidth, formData.micrographHeight);
    })();
    if (typeof parentAreaFields?.scalePixelsPerCentimeter === 'number') {
      scalePixelsPerCentimeter = parentAreaFields.scalePixelsPerCentimeter;
    }
    if (copiedPlacement) {
      console.log('[NewMicrographDialog] Copying placement from sibling:', {
        sourceId: formData.copySourceMicrographId,
        placementType: copiedPlacement.placementType,
        scaleAssumedFromWidthRatio: copiedPlacement.scaleAssumedFromWidthRatio,
        scalePixelsPerCentimeter,
      });
    }

    // Build orientation info based on selected method (only for reference micrographs)
    const orientationInfo = (() => {
      // Associated micrographs don't have orientation data
      if (isAssociated) {
        return undefined;
      }

      if (formData.orientationMethod === 'unoriented') {
        return { orientationMethod: 'unoriented' as const };
      } else if (formData.orientationMethod === 'trendPlunge') {
        return {
          orientationMethod: 'trendPlunge' as const,
          topTrend: formData.topTrend ? parseFloat(formData.topTrend) : undefined,
          topPlunge: formData.topPlunge ? parseFloat(formData.topPlunge) : undefined,
          topReferenceCorner: formData.topReferenceCorner || undefined,
          sideTrend: formData.sideTrend ? parseFloat(formData.sideTrend) : undefined,
          sidePlunge: formData.sidePlunge ? parseFloat(formData.sidePlunge) : undefined,
          sideReferenceCorner: formData.sideReferenceCorner || undefined,
          trendPlungeStrike: formData.trendPlungeStrike
            ? parseFloat(formData.trendPlungeStrike)
            : undefined,
          trendPlungeDip: formData.trendPlungeDip ? parseFloat(formData.trendPlungeDip) : undefined,
        };
      } else if (formData.orientationMethod === 'fabricReference') {
        return {
          orientationMethod: 'fabricReference' as const,
          fabricReference: formData.fabricReference || undefined,
          fabricStrike: formData.fabricStrike ? parseFloat(formData.fabricStrike) : undefined,
          fabricDip: formData.fabricDip ? parseFloat(formData.fabricDip) : undefined,
          fabricTrend: formData.fabricTrend ? parseFloat(formData.fabricTrend) : undefined,
          fabricPlunge: formData.fabricPlunge ? parseFloat(formData.fabricPlunge) : undefined,
          fabricRake: formData.fabricRake ? parseFloat(formData.fabricRake) : undefined,
          lookDirection: formData.lookDirection || undefined,
        };
      }
      return { orientationMethod: 'unoriented' as const };
    })();

    // Generate micrograph ID
    const micrographId = crypto.randomUUID();

    try {
      // Move image from scratch to project folder
      if (window.api && scratchIdentifier) {
        console.log(
          `[NewMicrographDialog] Moving scratch JPEG to project folder for micrograph ${micrographId}`
        );

        const moveResult = await window.api.moveFromScratch(
          scratchIdentifier,
          projectId,
          micrographId
        );

        console.log('[NewMicrographDialog] Image moved successfully:', moveResult);

        // Clear scratch identifier since it's been moved
        setScratchIdentifier(null);

        // NOTE: Image variants (uiImages, compositeImages, thumbnails, etc.) are NOT generated here.
        // They will only be generated when:
        // 1. Saving project to .smz file
        // 2. Uploading to Strabo server
        // For local work in StraboMicro2, only the images/ folder is populated.
      } else {
        console.warn(
          '[NewMicrographDialog] window.api not available or no scratch identifier - skipping image move'
        );
      }

      // A copied affine placement needs this image's own overlay tiles (they hold the
      // warped pixels), baked from the moved image under a key unique to this
      // micrograph. Hand-registered 3-point placements already baked theirs in the
      // registration modal.
      let copiedAffineTileHash: string | undefined;
      if (copiedPlacement?.placementType === 'affine' && copiedPlacement.affineMatrix && window.api) {
        const folderPaths = await window.api.getProjectFolderPaths(projectId);
        if (!folderPaths) {
          throw new Error('Project folder paths are unavailable, so the copied placement could not be applied.');
        }
        copiedAffineTileHash = micrographId;
        await bakeAffineTilesForCopy(
          `${folderPaths.images}/${micrographId}`,
          copiedAffineTileHash,
          copiedPlacement.affineMatrix
        );
      }

      // A mosaic whose original images are kept (image stitcher, decisions 26 to 31): each
      // original's image is made ready first (converted like any import, turned and mirrored like
      // the mosaic was, moved into the project), so that the mosaic and its originals can then
      // be added to the project together, as one undo step.
      const keptOriginals: Array<{ id: string; original: MosaicOriginal; width: number; height: number; placement: RectanglePlacement }> = [];
      const failedOriginals: string[] = [];
      if (mosaic?.originals && window.api) {
        const mosaicImported = orientedSize(appliedOrientation, formData.micrographWidth, formData.micrographHeight);
        const total = mosaic.originals.length;
        for (let k = 0; k < total; k++) {
          const original = mosaic.originals[k];
          setOriginalsProgress({ done: k, total });
          try {
            const converted = await window.api.convertToScratchJPEG(original.path);
            const imported = { width: converted.jpegWidth, height: converted.jpegHeight };
            if (!isIdentityOrientation(appliedOrientation)) {
              await window.api.rotateImage(converted.scratchPath, appliedOrientation.rotation, appliedOrientation.flip);
            }
            const id = crypto.randomUUID();
            await window.api.moveFromScratch(converted.identifier, projectId, id);
            keptOriginals.push({
              id,
              original,
              ...orientedSize(appliedOrientation, imported.width, imported.height),
              placement: originalPlacement({
                original,
                mosaicBuilt: { width: mosaic.width, height: mosaic.height },
                mosaicImported,
                originalImported: imported,
                orientation: appliedOrientation,
              }),
            });
          } catch (error) {
            console.error('[NewMicrographDialog] Could not add the original image', original.path, error);
            failedOriginals.push(original.name);
          }
        }
        setOriginalsProgress({ done: total, total });
      }

      // Create micrograph object
      const micrograph = {
        id: micrographId,
        name: formData.micrographName || formData.micrographFileName || 'Unnamed Micrograph',
        notes: formData.micrographNotes || undefined,
        imageFilename: formData.micrographFileName,
        // imagePath is now just the micrograph ID (image stored in project folder)
        imagePath: micrographId,
        imageWidth: formData.micrographWidth,
        imageHeight: formData.micrographHeight,
        width: formData.micrographWidth, // Legacy field
        height: formData.micrographHeight, // Legacy field
        opacity: formData.opacity,
        // LEGACY COMPATIBILITY: imageType must be at micrograph level AND duplicated in instrument.dataType
        // The legacy app writes the same value to both locations. See instrument object below.
        imageType: formData.imageType || undefined,
        polish: formData.micrographPolished,
        polishDescription: formData.micrographPolishDescription || undefined,
        orientationInfo,
        scalePixelsPerCentimeter,
        // Associated micrograph fields
        parentID: parentMicrographId || undefined,
        ...(isAssociated &&
          formData.locationMethod === 'Locate as a scaled rectangle' && {
            offsetInParent: {
              X: formData.offsetInParent.X,
              Y: formData.offsetInParent.Y,
            },
            rotation: formData.rotationAngle,
          }),
        ...(isAssociated &&
          formData.locationMethod === 'Locate by an approximate point' && {
            pointInParent: {
              X: formData.offsetInParent.X,
              Y: formData.offsetInParent.Y,
            },
          }),
        ...(isAssociated &&
          formData.locationMethod === '3-Point Registration' && {
            placementType: 'affine' as const,
            affineMatrix: formData.affineMatrix,
            controlPoints: formData.affineControlPoints,
            affineBoundsOffset: formData.affineBoundsOffset,
            affineTransformedWidth: formData.affineTransformedWidth,
            affineTransformedHeight: formData.affineTransformedHeight,
            affineTileHash: formData.affineTileHash, // Hash to locate affine tiles in cache
          }),
        ...(isAssociated &&
          formData.locationMethod === 'Place automatically on parent' &&
          formData.autoPlacement?.kind === 'rectangle' && {
            offsetInParent: {
              X: formData.autoPlacement.offsetX,
              Y: formData.autoPlacement.offsetY,
            },
            rotation: formData.autoPlacement.rotation,
          }),
        ...(isAssociated &&
          formData.locationMethod === 'Place automatically on parent' &&
          formData.autoPlacement?.kind === 'affine' && {
            placementType: 'affine' as const,
            affineMatrix: formData.autoPlacement.matrix,
            controlPoints: formData.autoPlacement.controlPoints,
            affineBoundsOffset: formData.autoPlacement.boundsOffset,
            affineTransformedWidth: formData.autoPlacement.transformedWidth,
            affineTransformedHeight: formData.autoPlacement.transformedHeight,
            affineTileHash: formData.autoPlacement.tileHash,
          }),
        ...(isAssociated &&
          formData.locationMethod === 'Copy from existing micrograph' && {
            ...copiedPlacementFields,
            ...(copiedAffineTileHash ? { affineTileHash: copiedAffineTileHash } : {}),
          }),
        ...(parentAreaFields ? (({ scalePixelsPerCentimeter: _scale, ...fields }) => fields)(parentAreaFields) : {}),
        instrument: {
          instrumentType: formData.instrumentType || undefined,
          otherInstrumentType: formData.otherInstrumentType || undefined,
          // LEGACY COMPATIBILITY: instrument.dataType stores the "Data Type" dropdown value
          // For TEM/STEM/SEM/Microprobe, this is the primary data type selection.
          // For Optical/Scanner/FTIR/Raman/AFM, dataType is empty (they only have imageType).
          // Note: instrument.imageType does NOT exist in the legacy schema.
          dataType: formData.dataType || undefined,
          instrumentBrand: formData.instrumentBrand || undefined,
          instrumentModel: formData.instrumentModel || undefined,
          university: formData.university || undefined,
          laboratory: formData.laboratory || undefined,
          dataCollectionSoftware: formData.dataCollectionSoftware || undefined,
          dataCollectionSoftwareVersion: formData.dataCollectionSoftwareVersion || undefined,
          postProcessingSoftware: formData.postProcessingSoftware || undefined,
          postProcessingSoftwareVersion: formData.postProcessingSoftwareVersion || undefined,
          filamentType: formData.filamentType || undefined,
          instrumentNotes: formData.instrumentNotes || undefined,
        },
        isMicroVisible: true,
        isFlipped: false,
      };
      // An affine placement (3-Point Registration, automatic, copied) stores its real scale: the
      // parent's over the matrix's enlargement (src/utils/affineScale.ts). The XPL sibling below
      // shares it.
      if (micrograph.placementType === 'affine' && parentMicrographId) {
        const parentScale = findMicrographById(useAppStore.getState().project, parentMicrographId)?.scalePixelsPerCentimeter;
        const real = affineRealScale(parentScale, micrograph.affineMatrix);
        if (real !== null) micrograph.scalePixelsPerCentimeter = real;
      }

      // Add micrograph to store. A false return means the target sample no longer
      // exists in the project — fail loudly instead of continuing with a micrograph
      // that was never actually added (the image file has already been moved, but
      // without metadata it would be silently orphaned).
      if (!useAppStore.getState().addMicrograph(targetSampleId, micrograph)) {
        throw new Error(
          'The target sample no longer exists in the project, so the micrograph could not be created. Please close this dialog and try again.'
        );
      }

      console.log('Micrograph created successfully:', micrograph.id);

      // The mosaic's original images: associated micrographs of it, placed from the stitch
      // layout, hidden for this person at first (the eye icon; decision 26). Added right after
      // the mosaic, with nothing awaited in between, so one Undo removes them all with it.
      for (const kept of keptOriginals) {
        const fileName = kept.original.path.split(/[\\/]/).pop() || kept.original.name;
        const child: MicrographMetadata = {
          id: kept.id,
          name: kept.original.name,
          imageFilename: fileName,
          imagePath: kept.id,
          imageWidth: kept.width,
          imageHeight: kept.height,
          width: kept.width,
          height: kept.height,
          opacity: 1,
          imageType: micrograph.imageType,
          polish: micrograph.polish,
          polishDescription: micrograph.polishDescription,
          orientationInfo: { orientationMethod: 'unoriented' as const },
          scalePixelsPerCentimeter: micrograph.scalePixelsPerCentimeter / kept.placement.scale,
          parentID: micrograph.id,
          offsetInParent: { X: kept.placement.offsetX, Y: kept.placement.offsetY },
          rotation: kept.placement.rotation,
          instrument: micrograph.instrument,
          isMicroVisible: false,
          isFlipped: false,
        };
        if (!useAppStore.getState().addMicrograph(targetSampleId, child)) failedOriginals.push(kept.original.name);
      }

      // If there's a corresponding XPL image, create it as an associated micrograph
      let xplMicrograph: typeof micrograph | null = null;
      if (xplScratchIdentifier && xplFileName && window.api) {
        const xplMicrographId = crypto.randomUUID();

        // Move XPL image from scratch to project folder
        console.log(
          `[NewMicrographDialog] Moving XPL scratch JPEG to project folder for micrograph ${xplMicrographId}`
        );

        const xplMoveResult = await window.api.moveFromScratch(
          xplScratchIdentifier,
          projectId,
          xplMicrographId
        );

        console.log('[NewMicrographDialog] XPL image moved successfully:', xplMoveResult);

        // Extract name without extension for XPL micrograph name
        const xplNameWithoutExt =
          xplFileName.substring(0, xplFileName.lastIndexOf('.')) || xplFileName;

        // Create sibling micrograph - inherits everything from main except imageType
        // Sibling has the SAME parent as main (they are siblings, not parent/child)
        const siblingImageType = partnerImageType(formData.imageType);

        // An affine-placed main image renders from tiles keyed by affineTileHash, which
        // hold the WARPED pixels of one specific image. The XPL sibling shares the
        // geometry but must bake its own tiles under its own key, or it would render
        // the PPL pixels.
        let xplAffineTileHash: string | undefined;
        if (micrograph.placementType === 'affine' && micrograph.affineMatrix) {
          const folderPaths = await window.api.getProjectFolderPaths(projectId);
          if (!folderPaths) {
            throw new Error('Project folder paths are unavailable, so the XPL sibling could not be placed.');
          }
          xplAffineTileHash = xplMicrographId;
          await bakeAffineTilesForCopy(
            `${folderPaths.images}/${xplMicrographId}`,
            xplAffineTileHash,
            micrograph.affineMatrix
          );
        }

        xplMicrograph = {
          ...micrograph,
          id: xplMicrographId,
          name: xplNameWithoutExt,
          imageFilename: xplFileName,
          imagePath: xplMicrographId,
          // parentID is already inherited from micrograph via spread
          // Override imageType to complement of main
          imageType: siblingImageType,
          // For Optical Microscopy and Scanner, instrument.dataType is empty (only imageType is used)
          // The instrument object is inherited from main via spread, which is correct
          ...(xplAffineTileHash ? { affineTileHash: xplAffineTileHash } : {}),
        };

        if (!useAppStore.getState().addMicrograph(targetSampleId, xplMicrograph)) {
          throw new Error(
            'The target sample no longer exists in the project, so the XPL sibling micrograph could not be created. Please close this dialog and try again.'
          );
        }
        console.log('Sibling micrograph created successfully:', xplMicrograph.id);

        // Link as siblings - PPL is always primary, XPL is always secondary
        if (polarizedRole(formData.imageType) === 'PPL') {
          // Main is PPL (primary), sibling is XPL (secondary)
          useAppStore.getState().linkSiblingImages(micrograph.id, xplMicrograph.id);
        } else {
          // Main is XPL (secondary), sibling is PPL (primary)
          useAppStore.getState().linkSiblingImages(xplMicrograph.id, micrograph.id);
        }
        console.log('PPL/XPL sibling link created:', micrograph.id, '<->', xplMicrograph.id);

        // Clear XPL scratch identifier since it's been moved
        setXplScratchIdentifier(null);
      }

      // Select the PPL micrograph (the main one the user was creating)
      useAppStore.getState().selectMicrograph(micrograph.id);

      // Capture project state immediately after all mutations (addMicrograph,
      // linkSiblingImages, etc.) while the store is guaranteed to contain the
      // new micrograph. Previously, a setTimeout(fn, 0) re-read from the store,
      // which could race with middleware (persist/temporal/devtools) and return
      // a snapshot missing the newly added micrograph.
      const projectForThumbnails = useAppStore.getState().project;

      if (projectForThumbnails && window.api) {
        // If this is an associated micrograph (has parentID), regenerate parent's thumbnail
        if (micrograph.parentID) {
          console.log(
            `[NewMicrographDialog] Generating composite thumbnail for parent: ${micrograph.parentID}`
          );

          window.api
            .generateCompositeThumbnail(projectForThumbnails.id, micrograph.parentID, projectForThumbnails)
            .then(() => {
              console.log(
                '[NewMicrographDialog] Successfully generated parent composite thumbnail'
              );
              window.dispatchEvent(
                new CustomEvent('thumbnail-generated', {
                  detail: { micrographId: micrograph.parentID },
                })
              );
            })
            .catch((error) => {
              console.error(
                '[NewMicrographDialog] Failed to generate parent composite thumbnail:',
                error
              );
            });
        }

        // Generate thumbnail for the new micrograph itself
        console.log(
          `[NewMicrographDialog] Generating composite thumbnail for new micrograph: ${micrograph.id}`
        );

        window.api
          .generateCompositeThumbnail(projectForThumbnails.id, micrograph.id, projectForThumbnails)
          .then(() => {
            console.log('[NewMicrographDialog] Successfully generated composite thumbnail');
            window.dispatchEvent(
              new CustomEvent('thumbnail-generated', { detail: { micrographId: micrograph.id } })
            );
          })
          .catch((error) => {
            console.error('[NewMicrographDialog] Failed to generate composite thumbnail:', error);
          });

        // If there's an XPL micrograph, generate its thumbnail too
        if (xplMicrograph) {
          console.log(
            `[NewMicrographDialog] Generating thumbnail for XPL micrograph: ${xplMicrograph.id}`
          );

          window.api
            .generateCompositeThumbnail(projectForThumbnails.id, xplMicrograph.id, projectForThumbnails)
            .then(() => {
              console.log('[NewMicrographDialog] Successfully generated XPL thumbnail');
              window.dispatchEvent(
                new CustomEvent('thumbnail-generated', {
                  detail: { micrographId: xplMicrograph!.id },
                })
              );
            })
            .catch((error) => {
              console.error('[NewMicrographDialog] Failed to generate XPL thumbnail:', error);
            });
        }
      }

      // Thumbnails of the mosaic's original images, one after the other (they are large)
      if (projectForThumbnails && window.api && keptOriginals.length > 0) {
        const api = window.api;
        void (async () => {
          for (const kept of keptOriginals) {
            try {
              await api.generateCompositeThumbnail(projectForThumbnails.id, kept.id, projectForThumbnails);
              window.dispatchEvent(new CustomEvent('thumbnail-generated', { detail: { micrographId: kept.id } }));
            } catch (error) {
              console.error('[NewMicrographDialog] Failed to generate the thumbnail of an original image:', error);
            }
          }
        })();
      }
      if (failedOriginals.length > 0) {
        alert(`The mosaic was added, but ${failedOriginals.length === 1 ? 'one original image' : `${failedOriginals.length} original images`} could not be added: ${failedOriginals.join(', ')}`);
      }

      // Close dialog immediately (don't block on thumbnail generation)
      handleCancel();
    } catch (error) {
      console.error('[NewMicrographDialog] Error creating micrograph:', error);
      alert(
        `Failed to create micrograph: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  };

  const handleFinish = async () => {
    // Re-entrancy guard. Finish stays clickable while the (async) creation runs,
    // so a double-click used to invoke this twice; the two runs interleaved over
    // shared scratch-identifier state, leaving a ghost micrograph with no image
    // file plus an image:move-from-scratch ENOENT. Bail out on any re-entry.
    if (isFinishingRef.current) {
      console.warn(
        '[NewMicrographDialog] Finish already in progress — ignoring duplicate invocation'
      );
      return;
    }
    isFinishingRef.current = true;
    setIsCreating(true);
    try {
      await runFinish();
    } finally {
      isFinishingRef.current = false;
      setIsCreating(false);
    }
  };

  const validateOrientationStep = () => {
    // Unoriented is always valid
    if (formData.orientationMethod === 'unoriented') {
      return true;
    }

    // Trend and Plunge of Edges: Need TWO of THREE sets
    if (formData.orientationMethod === 'trendPlunge') {
      const hasTopEdge = formData.topTrend !== '' && formData.topPlunge !== '';
      const hasSideEdge = formData.sideTrend !== '' && formData.sidePlunge !== '';
      const hasStrikeDip = formData.trendPlungeStrike !== '' && formData.trendPlungeDip !== '';

      const completedSets = [hasTopEdge, hasSideEdge, hasStrikeDip].filter(Boolean).length;
      return completedSets >= 2;
    }

    // Fabric Reference Frame
    if (formData.orientationMethod === 'fabricReference') {
      // Must have fabric reference selection (XZ, YZ, or XY)
      if (!formData.fabricReference) return false;

      // Need EITHER (Strike AND Dip) OR (Trend AND (Plunge OR Rake))
      const hasStrikeDip = formData.fabricStrike !== '' && formData.fabricDip !== '';
      const hasTrendPlunge = formData.fabricTrend !== '' && formData.fabricPlunge !== '';
      const hasTrendRake = formData.fabricTrend !== '' && formData.fabricRake !== '';

      return hasStrikeDip || hasTrendPlunge || hasTrendRake;
    }

    return false;
  };

  const canProceed = () => {
    // Validate based on current step ID - much cleaner than numeric indices!
    switch (currentStepId) {
      case 'load':
        return formData.micrographFilePath !== '';

      case 'image-rotation':
        // Rotation is optional; the pending rotation is applied on Next
        return true;

      case 'instrument-info':
        // Shared rule: instrument type + image type, or just the free-text name for "Other"
        return isInstrumentInfoComplete(formData);

      case 'instrument-data':
        // No required fields, all optional
        return true;

      case 'instrument-settings':
        // No required fields, all optional
        return true;

      case 'metadata':
        // Required: micrographName
        return formData.micrographName?.trim() !== '';

      case 'orientation':
        // Reference micrograph only - validate orientation fields
        return validateOrientationStep();

      case 'scale-method':
        // Reference micrograph only - must select a scale method
        return formData.scaleMethod !== '';

      case 'scale-input':
        // Reference micrograph only - validate based on selected scale method
        if (formData.scaleMethod === 'Trace Scale Bar') {
          return (
            formData.scaleBarLineStart !== null &&
            formData.scaleBarLineEnd !== null &&
            formData.scaleBarLineLengthPixels !== '' &&
            formData.scaleBarPhysicalLength !== ''
          );
        } else if (formData.scaleMethod === 'Pixel Conversion Factor') {
          return formData.pixels !== '' && formData.physicalLength !== '';
        } else if (formData.scaleMethod === 'Provide Width/Height of Image') {
          return formData.imageWidthPhysical !== '' || formData.imageHeightPhysical !== '';
        }
        return false;

      case 'location-method':
        // Associated micrograph only - must select a location method; copying also
        // needs a source (this is the wizard's last step in that case)
        if (formData.locationMethod === 'Copy from existing micrograph') {
          return formData.copySourceMicrographId !== '';
        }
        if (formData.locationMethod === 'Same area as parent') {
          const { project } = useAppStore.getState();
          const parent = project && parentMicrographId ? findMicrographById(project, parentMicrographId) : null;
          return parentAreaUnavailableReason(parent, formData.micrographWidth, formData.micrographHeight) === null;
        }
        return formData.locationMethod !== '';

      case 'assoc-scale-method': {
        // Associated micrograph only - must select a scale method that's valid for the location method
        if (formData.scaleMethod === '') return false;

        // Validate that the selected scale method is valid for the current location method
        const isScaledRectangle = formData.locationMethod === 'Locate as a scaled rectangle';
        const validScaledRectangleMethods = [
          'Trace Scale Bar and Drag',
          'Stretch and Drag',
          'Pixel Conversion Factor',
          'Copy scale from an existing micrograph',
          'Provide Width/Height of Image',
        ];
        const validPointMethods = [
          'Trace Scale Bar',
          'Use Same Scale as Parent',
          'Pixel Conversion Factor',
          'Copy scale from an existing micrograph',
          'Provide Width/Height of Image',
        ];

        const validMethods = isScaledRectangle ? validScaledRectangleMethods : validPointMethods;
        if (formData.scaleMethod === 'Copy scale from an existing micrograph' && formData.scaleSourceId === '') return false;
        return validMethods.includes(formData.scaleMethod);
      }

      case 'location-placement':
        // Associated micrograph only - validate placement and scale inputs
        if (formData.locationMethod === 'Locate by an approximate point') {
          // Point must be placed
          if (formData.offsetInParent.X === 0 && formData.offsetInParent.Y === 0) return false;

          // Validate scale inputs based on scale method
          if (formData.scaleMethod === 'Trace Scale Bar') {
            return !!(formData.scaleBarLineLengthPixels && formData.scaleBarPhysicalLength);
          } else if (formData.scaleMethod === 'Pixel Conversion Factor' || formData.scaleMethod === 'Copy scale from an existing micrograph') {
            return !!(formData.pixels && formData.physicalLength);
          } else if (formData.scaleMethod === 'Provide Width/Height of Image') {
            return !!(formData.imageWidthPhysical || formData.imageHeightPhysical);
          } else if (formData.scaleMethod === 'Use Same Scale as Parent') {
            return true; // These methods don't need additional inputs
          }
          return false;
        } else if (formData.locationMethod === 'Locate as a scaled rectangle') {
          // Validate scale inputs based on scale method
          if (formData.scaleMethod === 'Trace Scale Bar and Drag') {
            return !!(formData.scaleBarLineLengthPixels && formData.scaleBarPhysicalLength);
          } else if (formData.scaleMethod === 'Pixel Conversion Factor' || formData.scaleMethod === 'Copy scale from an existing micrograph') {
            return !!(formData.pixels && formData.physicalLength);
          } else if (formData.scaleMethod === 'Provide Width/Height of Image') {
            return !!(formData.imageWidthPhysical || formData.imageHeightPhysical);
          } else if (
            formData.scaleMethod === 'Stretch and Drag' ||
            formData.scaleMethod === 'Use Same Scale as Parent'
          ) {
            return true; // These methods don't need additional inputs
          }
          return false;
        } else if (formData.locationMethod === '3-Point Registration') {
          // 3-Point Registration requires affine matrix to be computed
          return formData.affineMatrix !== null;
        } else if (formData.locationMethod === 'Place automatically on parent') {
          return formData.autoPlacement !== null;
        } else if (formData.locationMethod === 'Not Located') {
          // Not Located doesn't need position validation
          return true;
        }
        return false;

      default:
        return true;
    }
  };

  const updateDetector = (index: number, field: keyof Detector, value: string) => {
    setDetectors((prev) => {
      const updated = [...prev];
      updated[index] = { ...updated[index], [field]: value };
      return updated;
    });
  };

  const addDetector = () => {
    setDetectors((prev) => [...prev, { type: '', make: '', model: '' }]);
  };

  const removeDetector = (index: number) => {
    setDetectors((prev) => prev.filter((_, i) => i !== index));
  };

  const handleInstrumentFromDatabase = (instrument: InstrumentData) => {
    // Update form data with instrument info
    setFormData((prev) => ({
      ...prev,
      instrumentType: instrument.instrumentType || prev.instrumentType,
      instrumentBrand: instrument.instrumentBrand || '',
      instrumentModel: instrument.instrumentModel || '',
      university: instrument.university || '',
      laboratory: instrument.laboratory || '',
      dataCollectionSoftware: instrument.dataCollectionSoftware || '',
      dataCollectionSoftwareVersion: instrument.dataCollectionSoftwareVersion || '',
      postProcessingSoftware: instrument.postProcessingSoftware || '',
      postProcessingSoftwareVersion: instrument.postProcessingSoftwareVersion || '',
      filamentType: instrument.filamentType || '',
      instrumentNotes: instrument.instrumentNotes || '',
    }));

    // Update detectors
    if (instrument.detectors && instrument.detectors.length > 0) {
      setDetectors(
        instrument.detectors.map((d) => ({
          type: d.detectorType || '',
          make: d.detectorMake || '',
          model: d.detectorModel || '',
        }))
      );
    }
  };

  const renderOrientationStep = () => {
    return (
      <Stack spacing={3}>
        <Typography variant="h6">Orientation of Reference Micrograph</Typography>
        <Typography variant="body2" sx={{
          color: 'text.secondary'
        }}>
          Thin Section Oriented by:
        </Typography>

        <RadioGroup
          value={formData.orientationMethod}
          onChange={(e) =>
            updateField(
              'orientationMethod',
              e.target.value as 'unoriented' | 'trendPlunge' | 'fabricReference'
            )
          }
        >
          <FormControlLabel
            value="unoriented"
            control={<Radio />}
            label="Unoriented Thin Section"
          />
          <FormControlLabel
            value="trendPlunge"
            control={<Radio />}
            label="Trend and Plunge of Edges/Strike and Dip of Surface"
          />
          <FormControlLabel
            value="fabricReference"
            control={<Radio />}
            label="Fabric Reference Frame (XZ, YZ, XY Thin Sections)"
          />
        </RadioGroup>

        {formData.orientationMethod === 'trendPlunge' && (
          <Stack spacing={3} sx={{ pl: 4 }}>
            <Typography
              variant="body2"
              sx={{
                color: 'text.secondary',
                maxWidth: 600
              }}>
              Provide TWO of THREE: Select the arrow on each edge that represents a lower hemisphere
              plunge, and enter the trend and plunge information and/or provide the strike and dip
              of the thin section.
            </Typography>

            {/* Main layout: Side fields on left, Image preview with arrows on right */}
            <Box sx={{ display: 'flex', gap: 5, alignItems: 'flex-start', mt: 2 }}>
              {/* Left side: Side Edge Trend and Plunge fields */}
              <Stack spacing={2} sx={{ width: 120, flexShrink: 0, mt: '80px' }}>
                <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
                  Trend:
                </Typography>
                <TextField
                  type="number"
                  value={formData.sideTrend}
                  onChange={(e) => updateField('sideTrend', e.target.value)}
                  size="small"
                  slotProps={{
                    input: { endAdornment: '°' }
                  }}
                />

                <Typography variant="subtitle2" sx={{ fontWeight: 'bold', mt: 2 }}>
                  Plunge:
                </Typography>
                <TextField
                  type="number"
                  value={formData.sidePlunge}
                  onChange={(e) => updateField('sidePlunge', e.target.value)}
                  size="small"
                  slotProps={{
                    input: { endAdornment: '°' }
                  }}
                />
              </Stack>

              {/* Right side: Image preview with arrows */}
              <Box sx={{ position: 'relative', display: 'inline-block', mt: 10, ml: 8 }}>
                {/* Top Edge Trend and Plunge fields - positioned above image */}
                <Box
                  sx={{
                    position: 'absolute',
                    top: -100,
                    left: -35,
                    right: 0,
                    display: 'flex',
                    gap: 4,
                    justifyContent: 'center',
                  }}
                >
                  <Stack direction="row" spacing={2} sx={{
                    alignItems: 'center'
                  }}>
                    <Typography variant="subtitle2" sx={{ fontWeight: 'bold', minWidth: 60 }}>
                      Trend:
                    </Typography>
                    <TextField
                      type="number"
                      value={formData.topTrend}
                      onChange={(e) => updateField('topTrend', e.target.value)}
                      size="small"
                      sx={{ width: 120 }}
                      slotProps={{
                        input: { endAdornment: '°' }
                      }}
                    />
                    <Typography
                      variant="subtitle2"
                      sx={{ fontWeight: 'bold', minWidth: 60, ml: 2 }}
                    >
                      Plunge:
                    </Typography>
                    <TextField
                      type="number"
                      value={formData.topPlunge}
                      onChange={(e) => updateField('topPlunge', e.target.value)}
                      size="small"
                      sx={{ width: 120 }}
                      slotProps={{
                        input: { endAdornment: '°' }
                      }}
                    />
                  </Stack>
                </Box>
                {/* Top edge arrows - positioned at corners */}
                <RadioGroup
                  row
                  value={formData.topReferenceCorner}
                  onChange={(e) =>
                    updateField('topReferenceCorner', e.target.value as 'left' | 'right')
                  }
                >
                  {/* Left corner */}
                  <Box
                    sx={{
                      position: 'absolute',
                      top: -45,
                      left: -5,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.5,
                    }}
                  >
                    <Radio value="left" />
                    <Typography sx={{ fontSize: 28, lineHeight: 1 }}>→</Typography>
                  </Box>
                  {/* Right corner */}
                  <Box
                    sx={{
                      position: 'absolute',
                      top: -45,
                      right: -5,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.5,
                    }}
                  >
                    <Typography sx={{ fontSize: 28, lineHeight: 1 }}>←</Typography>
                    <Radio value="right" />
                  </Box>
                </RadioGroup>

                {/* Left edge arrows - positioned at corners */}
                <RadioGroup
                  value={formData.sideReferenceCorner}
                  onChange={(e) =>
                    updateField('sideReferenceCorner', e.target.value as 'top' | 'bottom')
                  }
                >
                  {/* Top corner */}
                  <Box
                    sx={{
                      position: 'absolute',
                      left: -55,
                      top: -5,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                    }}
                  >
                    <Radio value="top" />
                    <Typography sx={{ fontSize: 28, lineHeight: 1 }}>↓</Typography>
                  </Box>
                  {/* Bottom corner */}
                  <Box
                    sx={{
                      position: 'absolute',
                      left: -55,
                      bottom: -5,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                    }}
                  >
                    <Typography sx={{ fontSize: 28, lineHeight: 1 }}>↑</Typography>
                    <Radio value="bottom" />
                  </Box>
                </RadioGroup>

                {/* Image preview */}
                {isLoadingPreview ? (
                  <Box
                    sx={{
                      width: 300,
                      height: 300,
                      border: '1px solid',
                      borderColor: 'divider',
                      bgcolor: 'background.default',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 2,
                    }}
                  >
                    <CircularProgress />
                    <Typography variant="body2" sx={{
                      color: 'text.secondary'
                    }}>
                      {conversionProgress
                        ? `Converting image... ${conversionProgress.percent}%`
                        : 'Loading preview...'}
                    </Typography>
                    {conversionProgress && (
                      <Typography variant="caption" sx={{
                        color: 'text.secondary'
                      }}>
                        {conversionProgress.stage === 'reading' && 'Reading image file...'}
                        {conversionProgress.stage === 'converting' && 'Converting to JPEG...'}
                        {conversionProgress.stage === 'complete' && 'Complete!'}
                      </Typography>
                    )}
                  </Box>
                ) : micrographPreviewUrl ? (
                  <Box
                    component="img"
                    src={micrographPreviewUrl}
                    alt="Micrograph preview"
                    sx={{
                      width: 300,
                      height: 300,
                      objectFit: 'contain',
                      border: '1px solid',
                      borderColor: 'divider',
                      bgcolor: 'background.paper',
                    }}
                  />
                ) : (
                  <Box
                    sx={{
                      width: 300,
                      height: 300,
                      border: '1px solid',
                      borderColor: 'divider',
                      bgcolor: 'background.default',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Typography variant="body2" sx={{
                      color: 'text.secondary'
                    }}>
                      No image loaded
                    </Typography>
                  </Box>
                )}
              </Box>
            </Box>

            {/* Strike and Dip below the image */}
            <Box sx={{ display: 'flex', gap: 5, mt: 2 }}>
              {/* Spacer to match left side width */}
              <Box sx={{ width: 120, flexShrink: 0 }} />

              {/* Strike and Dip fields */}
              <Box sx={{ ml: '-20px' }}>
                <Stack direction="row" spacing={2} sx={{
                  alignItems: 'center'
                }}>
                  <Typography variant="subtitle2" sx={{ fontWeight: 'bold', minWidth: 60 }}>
                    Strike:
                  </Typography>
                  <TextField
                    type="number"
                    value={formData.trendPlungeStrike}
                    onChange={(e) => updateField('trendPlungeStrike', e.target.value)}
                    size="small"
                    sx={{ width: 120 }}
                    slotProps={{
                      input: { endAdornment: '°' }
                    }}
                  />
                  <Typography variant="subtitle2" sx={{ fontWeight: 'bold', minWidth: 40, ml: 2 }}>
                    Dip:
                  </Typography>
                  <TextField
                    type="number"
                    value={formData.trendPlungeDip}
                    onChange={(e) => updateField('trendPlungeDip', e.target.value)}
                    size="small"
                    sx={{ width: 120 }}
                    slotProps={{
                      input: { endAdornment: '°' }
                    }}
                  />
                </Stack>
              </Box>
            </Box>
          </Stack>
        )}

        {formData.orientationMethod === 'fabricReference' && (
          <Stack spacing={2} sx={{ pl: 4 }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
              Fabric Reference:{' '}
              <Typography
                component="span"
                variant="body2"
                sx={{
                  color: 'text.secondary',
                  fontWeight: 'normal'
                }}>
                (X - Lineation, Y - Perpendicular to lineation within the foliation plane, Z - Pole
                to foliation)
              </Typography>
            </Typography>
            <RadioGroup
              row
              value={formData.fabricReference}
              onChange={(e) => updateField('fabricReference', e.target.value as 'xz' | 'yz' | 'xy')}
            >
              <FormControlLabel value="xz" control={<Radio />} label="XZ" />
              <FormControlLabel value="yz" control={<Radio />} label="YZ" />
              <FormControlLabel value="xy" control={<Radio />} label="XY" />
            </RadioGroup>

            <Typography variant="subtitle2" sx={{ fontWeight: 'bold', mt: 1 }}>
              Foliation Orientation: (Geographic Coordinates)
            </Typography>
            <Stack direction="row" spacing={2}>
              <TextField
                label="Strike"
                type="number"
                value={formData.fabricStrike}
                onChange={(e) => updateField('fabricStrike', e.target.value)}
                sx={{ flex: 1 }}
                slotProps={{
                  input: { endAdornment: '°' }
                }}
              />
              <TextField
                label="Dip"
                type="number"
                value={formData.fabricDip}
                onChange={(e) => updateField('fabricDip', e.target.value)}
                sx={{ flex: 1 }}
                slotProps={{
                  input: { endAdornment: '°' }
                }}
              />
            </Stack>

            <Typography variant="subtitle2" sx={{ fontWeight: 'bold', mt: 1 }}>
              Lineation Orientation: (Geographic Coordinates)
            </Typography>
            <Stack direction="row" spacing={2} sx={{
              alignItems: 'flex-start'
            }}>
              <TextField
                label="Trend"
                type="number"
                value={formData.fabricTrend}
                onChange={(e) => updateField('fabricTrend', e.target.value)}
                helperText=" "
                sx={{ flex: 1 }}
                slotProps={{
                  input: { endAdornment: '°' }
                }}
              />
              <TextField
                label="Plunge"
                type="number"
                value={formData.fabricPlunge}
                onChange={(e) => updateField('fabricPlunge', e.target.value)}
                helperText=" "
                sx={{ flex: 1 }}
                slotProps={{
                  input: { endAdornment: '°' }
                }}
              />
              <Typography variant="body2" sx={{ px: 1, pt: 2 }}>
                OR
              </Typography>
              <TextField
                label="Rake"
                type="number"
                value={formData.fabricRake}
                onChange={(e) => updateField('fabricRake', e.target.value)}
                helperText="(RHR, 0-180)"
                sx={{ flex: 1 }}
                slotProps={{
                  input: { endAdornment: '°' }
                }}
              />
            </Stack>

            <Typography variant="subtitle2" sx={{ fontWeight: 'bold', mt: 1 }}>
              Look Direction:
            </Typography>
            <Typography
              variant="body2"
              sx={{
                color: 'text.secondary',
                fontStyle: 'italic'
              }}>
              When looking at the Reference micrograph, are you looking toward the lower hemisphere
              or upper hemisphere in geographic coordinates?
            </Typography>
            <RadioGroup
              value={formData.lookDirection}
              onChange={(e) => updateField('lookDirection', e.target.value as 'down' | 'up')}
            >
              <FormControlLabel
                value="down"
                control={<Radio />}
                label="Looking down through the micrograph (Lower hemisphere)"
              />
              <FormControlLabel
                value="up"
                control={<Radio />}
                label="Looking up through the micrograph (Upper hemisphere)"
              />
            </RadioGroup>
          </Stack>
        )}
      </Stack>
    );
  };

  const renderScaleInputStep = () => {
    const units = ['μm', 'mm', 'cm', 'm', 'inches'];

    if (formData.scaleMethod === 'Trace Scale Bar') {
      return (
        <Stack spacing={2}>
          <Typography variant="body2" sx={{
            color: 'text.secondary'
          }}>
            Draw a line over the scale bar in the micrograph, then enter the physical length that
            line represents.
          </Typography>

          {/* Toolbar and input fields all on one line */}
          <Box
            sx={{
              display: 'flex',
              gap: 2,
              alignItems: 'center',
              p: 1.5,
              border: '1px solid',
              borderColor: 'divider',
              borderRadius: 1,
              bgcolor: 'background.paper',
            }}
          >
            {/* Drawing tools */}
            <Stack direction="row" spacing={0.5}>
              <Tooltip title="Pointer Tool (Pan/Zoom)">
                <IconButton
                  size="small"
                  onClick={() => setCanvasTool('pointer')}
                  color={canvasTool === 'pointer' ? 'primary' : 'default'}
                >
                  <PanTool />
                </IconButton>
              </Tooltip>

              <Tooltip title="Line Tool (Draw Scale Bar)">
                <IconButton
                  size="small"
                  onClick={() => setCanvasTool('line')}
                  color={canvasTool === 'line' ? 'primary' : 'default'}
                >
                  <Timeline />
                </IconButton>
              </Tooltip>

              <Tooltip title="Reset Zoom">
                <IconButton size="small" onClick={() => canvasRef.current?.resetZoom()}>
                  <RestartAlt />
                </IconButton>
              </Tooltip>
            </Stack>

            <Divider orientation="vertical" flexItem />

            {/* Input fields */}
            <TextField
              required
              label="Line Length (pixels)"
              value={formData.scaleBarLineLengthPixels}
              size="small"
              sx={{ width: 180 }}
              slotProps={{
                input: { readOnly: true }
              }}
            />

            <TextField
              required
              label="Physical Length"
              type="number"
              value={formData.scaleBarPhysicalLength}
              onChange={(e) => updateField('scaleBarPhysicalLength', e.target.value)}
              size="small"
              sx={{ width: 150 }}
            />

            <TextField
              select
              required
              label="Units"
              value={formData.scaleBarUnits}
              onChange={(e) => updateField('scaleBarUnits', e.target.value)}
              size="small"
              sx={{ width: 100 }}
            >
              {units.map((unit) => (
                <MenuItem key={unit} value={unit}>
                  {unit}
                </MenuItem>
              ))}
            </TextField>
          </Box>

          {/* Canvas for drawing scale bar line */}
          {micrographPreviewUrl ? (
            <ScaleBarCanvas
              ref={canvasRef}
              imageUrl={micrographPreviewUrl}
              originalWidth={formData.micrographWidth}
              originalHeight={formData.micrographHeight}
              showToolbar={false}
              currentTool={canvasTool}
              onToolChange={setCanvasTool}
              onLineDrawn={(lineData) => {
                console.log('Line drawn:', lineData);
                // lineData.lengthPixels is already in original image pixels
                setFormData((prev) => ({
                  ...prev,
                  scaleBarLineStart: lineData.start,
                  scaleBarLineEnd: lineData.end,
                  scaleBarLineLengthPixels: lineData.lengthPixels.toFixed(2),
                }));
              }}
            />
          ) : (
            <Box
              sx={{
                height: 400,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                border: '2px dashed',
                borderColor: 'divider',
                borderRadius: 1,
              }}
            >
              {isLoadingPreview ? (
                <CircularProgress />
              ) : (
                <Typography sx={{
                  color: 'text.secondary'
                }}>Loading micrograph preview...</Typography>
              )}
            </Box>
          )}
        </Stack>
      );
    } else if (formData.scaleMethod === 'Pixel Conversion Factor') {
      return (
        <Stack spacing={2}>
          {/* Micrograph thumbnail preview */}
          {micrographPreviewUrl && (
            <Box
              sx={{
                display: 'flex',
                justifyContent: 'center',
                p: 2,
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
                bgcolor: 'background.paper',
              }}
            >
              <Box
                component="img"
                src={micrographPreviewUrl}
                alt="Micrograph preview"
                sx={{
                  maxWidth: '100%',
                  maxHeight: 400,
                  objectFit: 'contain',
                }}
              />
            </Box>
          )}
          <Typography variant="body2" sx={{
            color: 'text.secondary'
          }}>
            Enter the number of pixels that corresponds to a known physical length.
          </Typography>
          {mosaic?.scale && (
            <Alert severity="info">
              Filled in from the Image Stitcher: the scale of the original images, converted for the size of the mosaic.
            </Alert>
          )}
          <Box sx={{ display: 'flex', gap: 2 }}>
            <TextField
              fullWidth
              required
              label="Number of Pixels"
              type="number"
              value={formData.pixels}
              onChange={(e) => updateField('pixels', e.target.value)}
            />
            <TextField
              fullWidth
              required
              label="Physical Length"
              type="number"
              value={formData.physicalLength}
              onChange={(e) => updateField('physicalLength', e.target.value)}
            />
            <TextField
              fullWidth
              select
              required
              label="Units"
              value={formData.pixelUnits}
              onChange={(e) => updateField('pixelUnits', e.target.value)}
            >
              {units.map((unit) => (
                <MenuItem key={unit} value={unit}>
                  {unit}
                </MenuItem>
              ))}
            </TextField>
          </Box>
        </Stack>
      );
    } else if (formData.scaleMethod === 'Provide Width/Height of Image') {
      return (
        <Stack spacing={2}>
          {/* Micrograph thumbnail preview */}
          {micrographPreviewUrl && (
            <Box
              sx={{
                display: 'flex',
                justifyContent: 'center',
                p: 2,
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
                bgcolor: 'background.paper',
              }}
            >
              <Box
                component="img"
                src={micrographPreviewUrl}
                alt="Micrograph preview"
                sx={{
                  maxWidth: '100%',
                  maxHeight: 400,
                  objectFit: 'contain',
                }}
              />
            </Box>
          )}
          <Typography variant="body2" sx={{
            color: 'text.secondary'
          }}>
            Enter the physical width and/or height of the entire micrograph image. At least one
            dimension is required.
          </Typography>
          <Box sx={{ display: 'flex', gap: 2 }}>
            <TextField
              fullWidth
              label="Image Width"
              type="number"
              value={formData.imageWidthPhysical}
              onChange={(e) => updateField('imageWidthPhysical', e.target.value)}
              helperText="Physical width of the entire image"
            />
            <TextField
              fullWidth
              label="Image Height"
              type="number"
              value={formData.imageHeightPhysical}
              onChange={(e) => updateField('imageHeightPhysical', e.target.value)}
              helperText="Physical height of the entire image"
            />
            <TextField
              fullWidth
              select
              required
              label="Units"
              value={formData.sizeUnits}
              onChange={(e) => updateField('sizeUnits', e.target.value)}
            >
              {units.map((unit) => (
                <MenuItem key={unit} value={unit}>
                  {unit}
                </MenuItem>
              ))}
            </TextField>
          </Box>
        </Stack>
      );
    }

    return null;
  };

  // Render Micrograph Metadata step
  const renderMetadataStep = () => {
    return (
      <Stack spacing={2}>
        <Typography variant="body2" sx={{
          color: 'text.secondary'
        }}>
          Add descriptive information about this micrograph.
        </Typography>
        <TextField
          fullWidth
          required
          label="Name"
          value={formData.micrographName}
          onChange={(e) => updateField('micrographName', e.target.value)}
          helperText="Name for this micrograph"
        />
        <FormControlLabel
          control={
            <Checkbox
              checked={formData.micrographPolished}
              onChange={(e) => {
                updateField('micrographPolished', e.target.checked);
                // Clear polish description if unchecking
                if (!e.target.checked) {
                  updateField('micrographPolishDescription', '');
                }
              }}
            />
          }
          label="Polished?"
        />
        {formData.micrographPolished && (
          <TextField
            fullWidth
            required
            label="Polish Description"
            value={formData.micrographPolishDescription}
            onChange={(e) => updateField('micrographPolishDescription', e.target.value)}
            helperText="Required when 'Polished?' is checked"
          />
        )}
        <TextField
          fullWidth
          multiline
          rows={4}
          label="Notes"
          value={formData.micrographNotes}
          onChange={(e) => updateField('micrographNotes', e.target.value)}
        />
      </Stack>
    );
  };

  // Render Location Method Selection step (for associated micrographs)
  const renderLocationMethodStep = () => {
    // Sibling micrographs (same parent) whose placement this image can copy
    const copyCandidates = listCopyPlacementCandidates(
      useAppStore.getState().project,
      parentMicrographId,
      null,
      formData.micrographWidth,
      formData.micrographHeight
    );
    const isCopyMethod = formData.locationMethod === 'Copy from existing micrograph';
    // "Same area as parent": why this image cannot cover its parent exactly, or null
    const wizardProject = useAppStore.getState().project;
    const parentAreaReason = parentAreaUnavailableReason(
      wizardProject && parentMicrographId ? findMicrographById(wizardProject, parentMicrographId) : null,
      formData.micrographWidth,
      formData.micrographHeight
    );
    const selectedCopyCandidate =
      copyCandidates.find((c) => c.id === formData.copySourceMicrographId) ?? null;

    return (
      <Stack spacing={3}>
        <Typography variant="body2" sx={{
          color: 'text.secondary'
        }}>
          Choose how to locate this associated micrograph on its parent image. The default method
          (scaled rectangle) allows you to interactively position, resize, and rotate the image.
        </Typography>
        <RadioGroup
          value={formData.locationMethod}
          onChange={(e) => {
            // Reset scaleMethod when location method changes since each method has different valid options
            setFormData((prev) => ({
              ...prev,
              locationMethod: e.target.value as MicrographFormData['locationMethod'],
              scaleMethod: '',
              copySourceMicrographId: '',
              scaleSourceId: '',
              autoPlacement: null,
            }));
          }}
        >
          <FormControlLabel
            value="Locate as a scaled rectangle"
            control={<Radio />}
            label="Locate as a scaled rectangle"
          />
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
              ml: 4,
              mt: -1,
              mb: 2
            }}>
            Interactively position, resize, and rotate the image on the parent (recommended)
          </Typography>

          <FormControlLabel
            value="Locate by an approximate point"
            control={<Radio />}
            label="Locate by an approximate point"
          />
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
              ml: 4,
              mt: -1,
              mb: 2
            }}>
            Mark a single point showing approximate location
          </Typography>

          <FormControlLabel
            value="3-Point Registration"
            control={<Radio />}
            label="3-Point Registration"
          />
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
              ml: 4,
              mt: -1
            }}>
            Match 3+ corresponding features to compute precise alignment (handles rotation, scale, and skew)
          </Typography>

          <FormControlLabel
            value="Copy from existing micrograph"
            control={<Radio />}
            label="Copy location and scale from an existing micrograph"
            disabled={copyCandidates.length === 0}
            sx={{ mt: 2 }}
          />
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
              ml: 4,
              mt: -1
            }}>
            {copyCandidates.length === 0
              ? 'No sibling micrograph on this parent has a placement this image can copy'
              : 'Reproduce a sibling micrograph\'s placement exactly, whatever method located it. Finishes the import.'}
          </Typography>

          {isCopyMethod && copyCandidates.length > 0 && (
            <Stack spacing={1} sx={{ ml: 4, mt: 1 }}>
              <FormControl sx={{ minWidth: 300 }} size="small">
                <InputLabel>Select Micrograph</InputLabel>
                <Select
                  value={formData.copySourceMicrographId}
                  label="Select Micrograph"
                  onChange={(e) => updateField('copySourceMicrographId', e.target.value)}
                >
                  {copyCandidates.map((candidate) => (
                    <MenuItem key={candidate.id} value={candidate.id}>
                      {describeCopyPlacementCandidate(candidate)}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              {selectedCopyCandidate && !selectedCopyCandidate.sameDimensions && (
                <Alert severity="info" sx={{ maxWidth: 560 }}>
                  This image is {formData.micrographWidth} × {formData.micrographHeight} pixels and the
                  source is {selectedCopyCandidate.width} × {selectedCopyCandidate.height}. The scale
                  will be adjusted on the assumption that both images cover the same physical width.
                  Use Edit Location afterwards if the scale needs correcting.
                </Alert>
              )}
            </Stack>
          )}

          <FormControlLabel
            value="Same area as parent"
            control={<Radio />}
            label="Same area as parent"
            disabled={parentAreaReason !== null}
            sx={{ mt: 2 }}
          />
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
              ml: 4,
              mt: -1
            }}>
            {parentAreaReason !== null
              ? `Not available: ${parentAreaReason}`
              : 'Covers the parent exactly (for example element maps collected with it). Finishes the import.'}
          </Typography>

          <FormControlLabel
            value="Place automatically on parent"
            control={<Radio />}
            label="Place automatically on parent"
            sx={{ mt: 2 }}
          />
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
              ml: 4,
              mt: -1
            }}>
            StraboMicro finds where this image sits on its parent by matching features, then you check
            it. Works best when both show the same kind of view (PPL on PPL, XPL on XPL)
          </Typography>

          {/* TODO: Implement these location methods later
          <FormControlLabel
            value="Locate by known grid coordinates"
            control={<Radio />}
            label="Locate by known grid coordinates"
          />
          <Typography variant="caption" color="text.secondary" sx={{ ml: 4, mt: -1, mb: 2 }}>
            Enter precise grid coordinates for positioning
          </Typography>

          <FormControlLabel
            value="Not Located"
            control={<Radio />}
            label="Not Located"
          />
          <Typography variant="caption" color="text.secondary" sx={{ ml: 4, mt: -1 }}>
            Do not specify a location for this image
          </Typography>
          */}
        </RadioGroup>
      </Stack>
    );
  };

  // Render Scale Method Selection step (for associated micrographs)
  const renderAssociatedScaleMethodStep = () => {
    // Different scale options based on location method
    const isScaledRectangle = formData.locationMethod === 'Locate as a scaled rectangle';
    // "Copy scale from an existing micrograph" (Peter, 2026-10-29): any micrograph in the project with a scale
    const scaleSources = listScaleSources(useAppStore.getState().project, null);
    const isCopyScale = formData.scaleMethod === 'Copy scale from an existing micrograph';
    const scaleSource = isCopyScale ? scaleSources.find((src) => src.id === formData.scaleSourceId) ?? null : null;

    return (
      <Stack spacing={3}>
        <Typography variant="body2" sx={{
          color: 'text.secondary'
        }}>
          How do you wish to set the scale?
        </Typography>
        <RadioGroup
          value={formData.scaleMethod}
          onChange={(e) => updateField('scaleMethod', e.target.value)}
        >
          {isScaledRectangle && (
            <>
              <FormControlLabel
                value="Trace Scale Bar and Drag"
                control={<Radio />}
                label="Trace Scale Bar and Drag"
              />
              <Typography
                variant="caption"
                sx={{
                  color: 'text.secondary',
                  ml: 4,
                  mt: -1,
                  mb: 2
                }}>
                Interactive: trace scale bar, then drag/resize/rotate the image
              </Typography>

              <FormControlLabel
                value="Stretch and Drag"
                control={<Radio />}
                label="Stretch and Drag"
              />
              <Typography
                variant="caption"
                sx={{
                  color: 'text.secondary',
                  ml: 4,
                  mt: -1,
                  mb: 2
                }}>
                Interactive: stretch to fit, then drag/resize/rotate the image
              </Typography>
            </>
          )}

          {!isScaledRectangle && (
            <>
              <FormControlLabel
                value="Trace Scale Bar"
                control={<Radio />}
                label="Trace Scale Bar"
              />
              <Typography
                variant="caption"
                sx={{
                  color: 'text.secondary',
                  ml: 4,
                  mt: -1,
                  mb: 2
                }}>
                Trace a scale bar to set the scale
              </Typography>
            </>
          )}

          <FormControlLabel
            value="Pixel Conversion Factor"
            control={<Radio />}
            label="Pixel Conversion Factor"
          />
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
              ml: 4,
              mt: -1,
              mb: 2
            }}>
            Enter pixels per unit manually
          </Typography>

          <FormControlLabel
            value="Copy scale from an existing micrograph"
            control={<Radio />}
            label="Copy scale from an existing micrograph"
            disabled={scaleSources.length === 0}
          />
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
              ml: 4,
              mt: -1,
              mb: isCopyScale ? 1 : 2
            }}>
            {scaleSources.length === 0
              ? 'No micrograph in this project has a scale yet'
              : 'Use the scale of a micrograph taken at the same magnification, then drag this one into place'}
          </Typography>
          {isCopyScale && (
            <Stack spacing={1} sx={{ ml: 4, mb: 2 }}>
              <FormControl sx={{ minWidth: 300 }} size="small">
                <InputLabel id="wizard-copy-scale-source-label">Copy scale from</InputLabel>
                <Select
                  labelId="wizard-copy-scale-source-label"
                  value={formData.scaleSourceId}
                  label="Copy scale from"
                  onChange={(e) => updateField('scaleSourceId', e.target.value)}
                >
                  {scaleSources.map((src) => (
                    <MenuItem key={src.id} value={src.id}>{describeScaleSource(src)}</MenuItem>
                  ))}
                </Select>
              </FormControl>
              {scaleSource && (scaleSource.width !== formData.micrographWidth || scaleSource.height !== formData.micrographHeight) && (
                <Alert severity="info" sx={{ maxWidth: 560 }}>
                  This image is {formData.micrographWidth} × {formData.micrographHeight} pixels and {scaleSource.name} is{' '}
                  {scaleSource.width} × {scaleSource.height}. The scale is copied as it is, which is right when both
                  were taken at the same magnification and resolution.
                </Alert>
              )}
            </Stack>
          )}

          <FormControlLabel
            value="Provide Width/Height of Image"
            control={<Radio />}
            label="Provide Width/Height of Image"
          />
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
              ml: 4,
              mt: -1,
              mb: 2
            }}>
            Specify the physical dimensions of the image
          </Typography>

        </RadioGroup>
      </Stack>
    );
  };

  // Render Location & Scale step (for associated micrographs)
  const renderLocationPlacementStep = () => {
    // Handler for placement changes from the canvas
    const handlePlacementChange = (
      offsetX: number,
      offsetY: number,
      rotation: number,
      scaleX?: number,
      scaleY?: number
    ) => {
      console.log('[NewMicrographDialog] handlePlacementChange received:', {
        offsetX,
        offsetY,
        rotation,
        scaleX,
        scaleY,
      });
      setFormData((prev) => ({
        ...prev,
        offsetInParent: {
          X: offsetX,
          Y: offsetY,
        },
        rotationAngle: rotation,
        scaleX: scaleX !== undefined ? scaleX : prev.scaleX,
        scaleY: scaleY !== undefined ? scaleY : prev.scaleY,
      }));
    };

    // Handler for opacity changes from the canvas
    const handleOpacityChange = (newOpacity: number) => {
      setFormData((prev) => ({
        ...prev,
        opacity: newOpacity,
      }));
    };

    // Handler for scale data changes from the canvas
    const handleScaleDataChange = (data: {
      scaleBarLineLengthPixels?: number;
      scaleBarPhysicalLength?: number;
      scaleBarUnits?: string;
      pixels?: number;
      physicalLength?: number;
      pixelUnits?: string;
      imageWidthPhysical?: number;
      imageHeightPhysical?: number;
      sizeUnits?: string;
    }) => {
      setFormData((prev) => ({
        ...prev,
        scaleBarLineLengthPixels:
          data.scaleBarLineLengthPixels?.toString() || prev.scaleBarLineLengthPixels,
        scaleBarPhysicalLength:
          data.scaleBarPhysicalLength?.toString() || prev.scaleBarPhysicalLength,
        scaleBarUnits: data.scaleBarUnits || prev.scaleBarUnits,
        pixels: data.pixels?.toString() || prev.pixels,
        physicalLength: data.physicalLength?.toString() || prev.physicalLength,
        pixelUnits: data.pixelUnits || prev.pixelUnits,
        imageWidthPhysical: data.imageWidthPhysical?.toString() || prev.imageWidthPhysical,
        imageHeightPhysical: data.imageHeightPhysical?.toString() || prev.imageHeightPhysical,
        sizeUnits: data.sizeUnits || prev.sizeUnits,
      }));
    };

    // Render different canvas based on location method
    if (formData.locationMethod === 'Locate as a scaled rectangle') {
      // Ensure we have necessary data
      if (!parentMicrographId || !formData.micrographFilePath) {
        return (
          <Typography variant="body2" color="error">
            Error: Missing parent micrograph or child image data
          </Typography>
        );
      }

      return (
        <Stack spacing={2}>
          <Typography variant="h6">Position the Associated Micrograph</Typography>
          <PlacementCanvas
            parentMicrographId={parentMicrographId}
            childScratchPath={formData.micrographFilePath}
            childWidth={formData.micrographWidth}
            childHeight={formData.micrographHeight}
            scaleMethod={formData.scaleMethod === 'Copy scale from an existing micrograph' ? 'Pixel Conversion Factor' : formData.scaleMethod}
            initialPixelConversion={(() => {
              const source = formData.scaleMethod === 'Copy scale from an existing micrograph'
                ? listScaleSources(useAppStore.getState().project, null).find((src) => src.id === formData.scaleSourceId)
                : undefined;
              return source ? { pixels: String(source.scale), physicalLength: '1', unit: 'cm' } : undefined;
            })()}
            initialOffsetX={formData.offsetInParent.X}
            initialOffsetY={formData.offsetInParent.Y}
            initialRotation={formData.rotationAngle}
            // The saved scale (parent px per child px), so a step back and forth keeps the size
            initialScaleX={formData.scaleX}
            initialScaleY={formData.scaleY}
            initialOpacity={formData.opacity}
            onPlacementChange={handlePlacementChange}
            onOpacityChange={handleOpacityChange}
            onScaleDataChange={handleScaleDataChange}
          />
        </Stack>
      );
    }

    if (formData.locationMethod === 'Locate by an approximate point') {
      return (
        <Stack spacing={2}>
          <Typography variant="body2" sx={{
            color: 'text.secondary'
          }}>
            Click on the parent micrograph to place the center point of the associated micrograph.
          </Typography>
          <PointPlacementCanvas
            parentMicrographId={parentMicrographId!}
            childScratchPath={formData.micrographFilePath}
            childWidth={formData.micrographWidth}
            childHeight={formData.micrographHeight}
            scaleMethod={formData.scaleMethod === 'Copy scale from an existing micrograph' ? 'Pixel Conversion Factor' : formData.scaleMethod || ''}
            initialPixelConversion={(() => {
              const source = formData.scaleMethod === 'Copy scale from an existing micrograph'
                ? listScaleSources(useAppStore.getState().project, null).find((src) => src.id === formData.scaleSourceId)
                : undefined;
              return source ? { pixels: String(source.scale), physicalLength: '1', unit: 'cm' } : undefined;
            })()}
            initialOffsetX={formData.offsetInParent.X}
            initialOffsetY={formData.offsetInParent.Y}
            onPlacementChange={(offsetX, offsetY) => {
              setFormData((prev) => ({
                ...prev,
                offsetInParent: {
                  X: offsetX,
                  Y: offsetY,
                },
              }));
            }}
            onScaleDataChange={handleScaleDataChange}
          />
        </Stack>
      );
    }

    if (formData.locationMethod === 'Place automatically on parent') {
      if (!parentMicrographId || !formData.micrographFilePath) {
        return (
          <Typography variant="body2" color="error">
            Error: Missing parent micrograph or child image data
          </Typography>
        );
      }
      return (
        <AutoPlacementPanel
          parentMicrographId={parentMicrographId}
          detailPath={formData.micrographFilePath}
          detailWidth={formData.micrographWidth}
          detailHeight={formData.micrographHeight}
          detailImageType={formData.imageType}
          initialOpacity={formData.opacity}
          onOutcome={(autoPlacement) => setFormData((prev) => ({ ...prev, autoPlacement }))}
          onOpacityChange={handleOpacityChange}
          onPlaceByHand={(method) => {
            setFormData((prev) => ({
              ...prev,
              locationMethod: method,
              scaleMethod: method === 'Locate as a scaled rectangle' ? 'Stretch and Drag' : '',
              autoPlacement: null,
              offsetInParent: { X: 0, Y: 0 },
              rotationAngle: 0,
              scaleX: 1,
              scaleY: 1,
            }));
          }}
        />
      );
    }

    if (formData.locationMethod === '3-Point Registration') {
      const hasRegistration = formData.affineMatrix !== null;

      return (
        <Stack spacing={2}>
          <Typography variant="body2" sx={{
            color: 'text.secondary'
          }}>
            Use 3-point registration to precisely align this micrograph on its parent by matching
            corresponding features between both images.
          </Typography>

          <Box sx={{
            p: 3,
            border: '2px solid',
            borderColor: hasRegistration ? 'success.main' : 'divider',
            borderRadius: 1,
            bgcolor: hasRegistration ? 'success.light' : 'action.hover',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 2,
          }}>
            {hasRegistration ? (
              <>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <CheckCircle color="success" />
                  <Typography
                    variant="subtitle1"
                    sx={{
                      color: 'success.dark',
                      fontWeight: 'bold'
                    }}>
                    Registration Complete
                  </Typography>
                </Box>
                <Typography variant="body2" sx={{
                  color: 'text.primary'
                }}>
                  {formData.affineControlPoints?.length || 0} control points defined
                </Typography>
                <Button
                  variant="outlined"
                  onClick={() => setShowAffineRegistration(true)}
                >
                  Edit Registration
                </Button>
              </>
            ) : (
              <>
                <Typography
                  variant="body2"
                  sx={{
                    color: 'text.secondary',
                    textAlign: 'center'
                  }}>
                  Click the button below to open the registration interface where you can
                  click corresponding features on both images.
                </Typography>
                <Button
                  variant="contained"
                  onClick={() => setShowAffineRegistration(true)}
                  size="large"
                >
                  Start 3-Point Registration
                </Button>
              </>
            )}
          </Box>

          {hasRegistration && (
            <Typography variant="caption" sx={{
              color: 'text.secondary'
            }}>
              The overlay will be transformed using an affine matrix computed from your control points.
              This handles translation, rotation, scale, and skew corrections.
            </Typography>
          )}
        </Stack>
      );
    }

    // Fallback for unknown location method
    return (
      <Stack spacing={2}>
        <Typography variant="body2" color="error">
          Unknown location method: {formData.locationMethod}
        </Typography>
      </Stack>
    );
  };

  const renderStepContent = () => {
    // Route to content based on current step ID - much cleaner!
    switch (currentStepId) {
      case 'load':
        return (
          <Stack spacing={2}>
            <Typography variant="body2" sx={{
              color: 'text.secondary'
            }}>
              {isAssociated
                ? 'Select an associated micrograph image file to overlay on the parent micrograph. This image will be positioned and scaled relative to its parent.'
                : 'Select a reference micrograph image file to add to this sample. This will be the base image for your annotations and measurements.'}
            </Typography>
            <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start' }}>
              <TextField
                fullWidth
                required
                label="Micrograph File"
                value={formData.micrographFileName}
                helperText="Click 'Browse' to select an image file (TIFF, JPEG, PNG, BMP)"
                slotProps={{
                  input: { readOnly: true }
                }}
              />
              <Button
                variant="contained"
                onClick={handleBrowseImage}
                sx={{ minWidth: '120px', mt: 0 }}
                disabled={isLoadingPreview}
              >
                Browse...
              </Button>
            </Box>
            <Box sx={{ display: 'flex', gap: 2, alignItems: 'center' }}>
              <Typography variant="body2" sx={{ color: 'text.secondary', flex: 1 }}>
                {mosaic
                  ? (mosaic.originals
                    ? `This image is a mosaic made in the Image Stitcher. Its ${mosaic.originals.length} original images will be added as associated micrographs of it, hidden at first.`
                    : 'This image is a mosaic made in the Image Stitcher.')
                  : 'Several overlapping images of one area? Stitch them into one mosaic first.'}
              </Typography>
              <Button
                variant="outlined"
                onClick={() => setShowStitcher(true)}
                sx={{ minWidth: '120px', whiteSpace: 'nowrap' }}
                disabled={isLoadingPreview}
              >
                Stitch Images...
              </Button>
            </Box>
          </Stack>
        );
      case 'image-rotation':
        return (
          <Stack spacing={2}>
            <Alert severity="info">
              <strong>Rotate or flip the image pixels (optional).</strong> Rotation and flipping
              permanently change the imported image's pixels and control how the image appears
              everywhere it is shown — the main detail view, thumbnails, and exports. They do{' '}
              <strong>not</strong> affect how an associated micrograph is positioned on its parent
              image; placement is configured separately in a later step. Rotation and flip{' '}
              <strong>cannot be changed after import</strong>, so if the image was captured
              sideways, upside down, or mirrored, correct it now.
            </Alert>
            {/* Square container: both image dimensions are constrained to fit, so the
                rotated bounding box never overflows at 90°/270° */}
            <Box sx={{ display: 'flex', justifyContent: 'center' }}>
              <Box
                sx={{
                  width: 360,
                  height: 360,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  bgcolor: 'action.hover',
                  borderRadius: 1,
                }}
              >
                {micrographPreviewUrl ? (
                  <Box
                    component="img"
                    src={micrographPreviewUrl}
                    alt="Micrograph preview"
                    sx={{
                      maxWidth: '100%',
                      maxHeight: '100%',
                      transform: orientationCssTransform(pendingOrientation),
                      transition: 'transform 150ms ease',
                    }}
                  />
                ) : (
                  <CircularProgress />
                )}
              </Box>
            </Box>
            <Stack
              direction="row"
              spacing={2}
              sx={{
                alignItems: 'center',
                justifyContent: 'center'
              }}>
              <Tooltip title="Rotate 90° counter-clockwise">
                <span>
                  <IconButton
                    onClick={() => setPendingOrientation(orientationRotateCCW(pendingOrientation))}
                    disabled={isRotating || isLoadingPreview || !micrographPreviewUrl}
                  >
                    <RotateLeft />
                  </IconButton>
                </span>
              </Tooltip>
              <Typography variant="body2" sx={{ minWidth: 180, textAlign: 'center' }}>
                {orientationLabel(pendingOrientation)}
              </Typography>
              <Tooltip title="Rotate 90° clockwise">
                <span>
                  <IconButton
                    onClick={() => setPendingOrientation(orientationRotateCW(pendingOrientation))}
                    disabled={isRotating || isLoadingPreview || !micrographPreviewUrl}
                  >
                    <RotateRight />
                  </IconButton>
                </span>
              </Tooltip>
            </Stack>
            <Stack direction="row" sx={{
              justifyContent: 'center'
            }}>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={pendingOrientation.flip}
                    onChange={() => setPendingOrientation(toggleOrientationFlip(pendingOrientation))}
                    disabled={isRotating || isLoadingPreview || !micrographPreviewUrl}
                    size="small"
                  />
                }
                label="Flip (mirror) the image left-right"
              />
            </Stack>
            <Typography
              variant="caption"
              sx={{
                color: 'text.secondary',
                textAlign: 'center'
              }}>
              Resulting dimensions:{' '}
              {isQuarterTurn(pendingOrientation.rotation)
                ? `${formData.micrographHeight} × ${formData.micrographWidth}`
                : `${formData.micrographWidth} × ${formData.micrographHeight}`}{' '}
              pixels
            </Typography>
          </Stack>
        );
      case 'instrument-info':
        return (
          <Stack spacing={2}>
            {/* Top row: Load from existing (left) and Find in Database (right) - each 50% width */}
            <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start' }}>
              {/* Load Metadata from Previous Image - only show if there are existing micrographs with instrument data */}
              {existingMicrographs.length > 0 ? (
                <TextField
                  select
                  label="Load Metadata from Previous Image"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) {
                      handleCopyFromExisting(e.target.value);
                    }
                  }}
                  sx={{ flex: 1 }}
                >
                  <MenuItem value="">Select...</MenuItem>
                  {existingMicrographs.map((micro) => (
                    <MenuItem key={micro.id} value={micro.id}>
                      {micro.name}
                    </MenuItem>
                  ))}
                </TextField>
              ) : (
                <Box sx={{ flex: 1 }} />
              )}

              <Button
                variant="outlined"
                onClick={() => setShowInstrumentDatabase(true)}
                sx={{ flex: 1, py: 1.8 }}
              >
                Find Instrument in Database
              </Button>
            </Box>

            <TextField
              fullWidth
              required
              select
              label="Instrument Type"
              value={formData.instrumentType}
              onChange={(e) => {
                updateField('instrumentType', e.target.value);
                // Clear dependent fields when instrument type changes
                updateField('otherInstrumentType', '');
                updateField('dataType', '');
                updateField('imageType', '');
              }}
            >
              <MenuItem value="">Select Instrument Type...</MenuItem>
              <MenuItem value="Optical Microscopy">Optical Microscopy</MenuItem>
              <MenuItem value="Scanner">Scanner</MenuItem>
              <MenuItem value="Transmission Electron Microscopy (TEM)">
                Transmission Electron Microscopy (TEM)
              </MenuItem>
              <MenuItem value="Scanning Transmission Electron Microscopy (STEM)">
                Scanning Transmission Electron Microscopy (STEM)
              </MenuItem>
              <MenuItem value="Scanning Electron Microscopy (SEM)">
                Scanning Electron Microscopy (SEM)
              </MenuItem>
              <MenuItem value="Electron Microprobe">Electron Microprobe</MenuItem>
              <MenuItem value="Fourier Transform Infrared Spectroscopy (FTIR)">
                Fourier Transform Infrared Spectroscopy (FTIR)
              </MenuItem>
              <MenuItem value="Raman Spectroscopy">Raman Spectroscopy</MenuItem>
              <MenuItem value="Atomic Force Microscopy (AFM)">
                Atomic Force Microscopy (AFM)
              </MenuItem>
              <MenuItem value="Other">Other</MenuItem>
            </TextField>

            {formData.instrumentType === 'Other' && (
              <TextField
                fullWidth
                required
                label="Other Instrument Type"
                value={formData.otherInstrumentType}
                onChange={(e) => updateField('otherInstrumentType', e.target.value)}
                helperText="Required when 'Other' is selected"
              />
            )}

            {/* Data Type field - shown for TEM, STEM, SEM, Electron Microprobe */}
            {formData.instrumentType === 'Transmission Electron Microscopy (TEM)' && (
              <TextField
                fullWidth
                select
                label="Data Type"
                value={formData.dataType}
                onChange={(e) => {
                  updateField('dataType', e.target.value);
                  // Clear imageType when dataType changes
                  updateField('imageType', '');
                }}
              >
                <MenuItem value="">Select Data Type...</MenuItem>
                <MenuItem value="Bright Field">Bright Field</MenuItem>
                <MenuItem value="Dark Field">Dark Field</MenuItem>
                <MenuItem value="Electron Diffraction">Electron Diffraction</MenuItem>
                <MenuItem value="Energy Dispersive X-ray Spectroscopy (EDS)">
                  Energy Dispersive X-ray Spectroscopy (EDS)
                </MenuItem>
                <MenuItem value="Automated Crystal Orientation Mapping (ACOM)">
                  Automated Crystal Orientation Mapping (ACOM)
                </MenuItem>
                <MenuItem value="Energy Dispersive X-ray Tomography">
                  Energy Dispersive X-ray Tomography
                </MenuItem>
              </TextField>
            )}

            {formData.instrumentType === 'Scanning Transmission Electron Microscopy (STEM)' && (
              <TextField
                fullWidth
                select
                label="Data Type"
                value={formData.dataType}
                onChange={(e) => {
                  updateField('dataType', e.target.value);
                  updateField('imageType', '');
                }}
              >
                <MenuItem value="">Select Data Type...</MenuItem>
                <MenuItem value="Bright Field">Bright Field</MenuItem>
                <MenuItem value="Dark Field">Dark Field</MenuItem>
                <MenuItem value="Annular Dark Field (ADF)">Annular Dark Field (ADF)</MenuItem>
                <MenuItem value="High-Angle Annular Dark Field (HAADF)">
                  High-Angle Annular Dark Field (HAADF)
                </MenuItem>
                <MenuItem value="Energy Dispersive X-ray Spectroscopy (EDS)">
                  Energy Dispersive X-ray Spectroscopy (EDS)
                </MenuItem>
                <MenuItem value="Electron Energy Loss Spectroscopy (EELS)">
                  Electron Energy Loss Spectroscopy (EELS)
                </MenuItem>
                <MenuItem value="Cathodoluminescence (CL)">Cathodoluminescence (CL)</MenuItem>
              </TextField>
            )}

            {formData.instrumentType === 'Scanning Electron Microscopy (SEM)' && (
              <TextField
                fullWidth
                select
                label="Data Type"
                value={formData.dataType}
                onChange={(e) => {
                  updateField('dataType', e.target.value);
                  updateField('imageType', '');
                }}
              >
                <MenuItem value="">Select Data Type...</MenuItem>
                <MenuItem value="Secondary Electron (SE)">Secondary Electron (SE)</MenuItem>
                <MenuItem value="Backscatter Electron (BSE)">Backscatter Electron (BSE)</MenuItem>
                <MenuItem value="Forescatter Electron (FSE)">Forescatter Electron (FSE)</MenuItem>
                <MenuItem value="Electron Backscatter Diffraction (EBSD)">
                  Electron Backscatter Diffraction (EBSD)
                </MenuItem>
                <MenuItem value="Transmission Kikuchi Diffraction (TKD)">
                  Transmission Kikuchi Diffraction (TKD)
                </MenuItem>
                <MenuItem value="Electron Channeling Contrast Imaging (ECCI)">
                  Electron Channeling Contrast Imaging (ECCI)
                </MenuItem>
                <MenuItem value="Energy Dispersive X-ray Spectroscopy (EDS)">
                  Energy Dispersive X-ray Spectroscopy (EDS)
                </MenuItem>
                <MenuItem value="Wavelength-dispersive X-ray spectroscopy (WDS)">
                  Wavelength-dispersive X-ray spectroscopy (WDS)
                </MenuItem>
                <MenuItem value="Cathodoluminescence (CL)">Cathodoluminescence (CL)</MenuItem>
                <MenuItem value="Focused Ion Beam Scanning Electron Microscopy (FIB-SEM)">
                  Focused Ion Beam Scanning Electron Microscopy (FIB-SEM)
                </MenuItem>
              </TextField>
            )}

            {formData.instrumentType === 'Electron Microprobe' && (
              <TextField
                fullWidth
                select
                label="Data Type"
                value={formData.dataType}
                onChange={(e) => {
                  updateField('dataType', e.target.value);
                  updateField('imageType', '');
                }}
              >
                <MenuItem value="">Select Data Type...</MenuItem>
                <MenuItem value="Secondary Electron (SE)">Secondary Electron (SE)</MenuItem>
                <MenuItem value="Backscatter Electron (BSE)">Backscatter Electron (BSE)</MenuItem>
                <MenuItem value="Electron Channeling Contrast Imaging (ECCI)">
                  Electron Channeling Contrast Imaging (ECCI)
                </MenuItem>
                <MenuItem value="Energy Dispersive X-ray Spectroscopy (EDS)">
                  Energy Dispersive X-ray Spectroscopy (EDS)
                </MenuItem>
                <MenuItem value="Wavelength-dispersive X-ray spectroscopy (WDS)">
                  Wavelength-dispersive X-ray spectroscopy (WDS)
                </MenuItem>
                <MenuItem value="Cathodoluminescence (CL)">Cathodoluminescence (CL)</MenuItem>
              </TextField>
            )}

            {/* Image Type field - shown for Optical Microscopy, Scanner, FTIR, Raman, AFM */}
            {formData.instrumentType === 'Optical Microscopy' && (
              <TextField
                fullWidth
                required
                select
                label="Image Type"
                value={formData.imageType}
                onChange={(e) => updateField('imageType', e.target.value)}
              >
                <MenuItem value="">Select Image Type...</MenuItem>
                <MenuItem value="Plane Polarized Light">Plane Polarized Light</MenuItem>
                <MenuItem value="Cross Polarized Light">Cross Polarized Light</MenuItem>
                <MenuItem value="Reflected Light">Reflected Light</MenuItem>
                <MenuItem value="1/4 Lambda Plate">1/4 Lambda Plate</MenuItem>
                <MenuItem value="Cathodoluminescence">Cathodoluminescence</MenuItem>
                <MenuItem value="Gypsum Plate">Gypsum Plate</MenuItem>
              </TextField>
            )}

            {formData.instrumentType === 'Scanner' && (
              <TextField
                fullWidth
                required
                select
                label="Image Type"
                value={formData.imageType}
                onChange={(e) => updateField('imageType', e.target.value)}
              >
                <MenuItem value="">Select Image Type...</MenuItem>
                <MenuItem value="No Polarizer">No Polarizer</MenuItem>
                <MenuItem value="Plane Polarized">Plane Polarized</MenuItem>
                <MenuItem value="Cross Polarized">Cross Polarized</MenuItem>
                <MenuItem value="Other">Other</MenuItem>
              </TextField>
            )}

            {/* Add Corresponding Sibling Image button - shown for Optical Microscopy or Scanner + PPL or XPL */}
            {(formData.instrumentType === 'Optical Microscopy' || formData.instrumentType === 'Scanner') &&
              polarizedRole(formData.imageType) && (
                <Box sx={{ mt: 1 }}>
                  {xplFilePath ? (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <CheckCircle color="success" fontSize="small" />
                      <Typography variant="body2" sx={{ flex: 1 }}>
                        {partnerRole(formData.imageType)} Image: {xplFileName}
                      </Typography>
                      <IconButton
                        size="small"
                        onClick={() => {
                          setXplFilePath(null);
                          setXplFileName(null);
                          setXplWidth(null);
                          setXplHeight(null);
                          setXplScratchIdentifier(null);
                        }}
                        title={`Remove ${partnerRole(formData.imageType)} image`}
                      >
                        <Cancel fontSize="small" />
                      </IconButton>
                    </Box>
                  ) : (
                    <Button
                      variant="outlined"
                      size="small"
                      onClick={handleAddXplImage}
                      disabled={isLoadingXpl}
                    >
                      {isLoadingXpl ? <CircularProgress size={16} sx={{ mr: 1 }} /> : null}
                      Add Corresponding {partnerRole(formData.imageType)} Image?
                    </Button>
                  )}
                </Box>
              )}

            {(formData.instrumentType === 'Fourier Transform Infrared Spectroscopy (FTIR)' ||
              formData.instrumentType === 'Raman Spectroscopy') && (
              <TextField
                fullWidth
                required
                select
                label="Image Type"
                value={formData.imageType}
                onChange={(e) => updateField('imageType', e.target.value)}
              >
                <MenuItem value="">Select Image Type...</MenuItem>
                <MenuItem value="False Color Map">False Color Map</MenuItem>
                <MenuItem value="Intensity Map">Intensity Map</MenuItem>
              </TextField>
            )}

            {formData.instrumentType === 'Atomic Force Microscopy (AFM)' && (
              <TextField
                fullWidth
                required
                select
                label="Image Type"
                value={formData.imageType}
                onChange={(e) => updateField('imageType', e.target.value)}
              >
                <MenuItem value="">Select Image Type...</MenuItem>
                <MenuItem value="Topography Image">Topography Image</MenuItem>
              </TextField>
            )}

            {/* Conditional Image Type based on Data Type for TEM */}
            {formData.instrumentType === 'Transmission Electron Microscopy (TEM)' &&
              formData.dataType === 'Electron Diffraction' && (
                <TextField
                  fullWidth
                  required
                  select
                  label="Image Type"
                  value={formData.imageType}
                  onChange={(e) => updateField('imageType', e.target.value)}
                >
                  <MenuItem value="">Select Image Type...</MenuItem>
                  <MenuItem value="Selected Area Electron Diffraction (SAED)">
                    Selected Area Electron Diffraction (SAED)
                  </MenuItem>
                  <MenuItem value="Convergent Beam Electron Diffraction (CBED)">
                    Convergent Beam Electron Diffraction (CBED)
                  </MenuItem>
                  <MenuItem value="Nano Beam Diffraction (NBD)">
                    Nano Beam Diffraction (NBD)
                  </MenuItem>
                  <MenuItem value="Large Area Convergent Beam Electron Diffraction (LACBED)">
                    Large Area Convergent Beam Electron Diffraction (LACBED)
                  </MenuItem>
                </TextField>
              )}

            {/* Conditional Image Type based on Data Type for STEM CL */}
            {formData.instrumentType === 'Scanning Transmission Electron Microscopy (STEM)' &&
              formData.dataType === 'Cathodoluminescence (CL)' && (
                <TextField
                  fullWidth
                  required
                  select
                  label="Image Type"
                  value={formData.imageType}
                  onChange={(e) => updateField('imageType', e.target.value)}
                >
                  <MenuItem value="">Select Image Type...</MenuItem>
                  <MenuItem value="Panchromatic CL Image">Panchromatic CL Image</MenuItem>
                  <MenuItem value="Wavelength Filtered CL Image">
                    Wavelength Filtered CL Image
                  </MenuItem>
                  <MenuItem value="Cathodoluminescence Spectroscopy">
                    Cathodoluminescence Spectroscopy
                  </MenuItem>
                </TextField>
              )}

            {/* Conditional Image Type based on Data Type for SEM EBSD */}
            {formData.instrumentType === 'Scanning Electron Microscopy (SEM)' &&
              formData.dataType === 'Electron Backscatter Diffraction (EBSD)' && (
                <TextField
                  fullWidth
                  required
                  select
                  label="Image Type"
                  value={formData.imageType}
                  onChange={(e) => updateField('imageType', e.target.value)}
                >
                  <MenuItem value="">Select Image Type...</MenuItem>
                  <MenuItem value="Orientation (Euler)">Orientation (Euler)</MenuItem>
                  <MenuItem value="Orientation (IPF-X)">Orientation (IPF-X)</MenuItem>
                  <MenuItem value="Orientation (IPF-Y)">Orientation (IPF-Y)</MenuItem>
                  <MenuItem value="Orientation (IPF-Z)">Orientation (IPF-Z)</MenuItem>
                  <MenuItem value="Band Contrast">Band Contrast</MenuItem>
                  <MenuItem value="Phase Map">Phase Map</MenuItem>
                  <MenuItem value="Misorientation to Mean">Misorientation to Mean</MenuItem>
                  <MenuItem value="Grain Boundaries">Grain Boundaries</MenuItem>
                  <MenuItem value="Sub-grain Boundaries">Sub-grain Boundaries</MenuItem>
                </TextField>
              )}

            {/* Conditional Image Type based on Data Type for SEM CL */}
            {formData.instrumentType === 'Scanning Electron Microscopy (SEM)' &&
              formData.dataType === 'Cathodoluminescence (CL)' && (
                <TextField
                  fullWidth
                  required
                  select
                  label="Image Type"
                  value={formData.imageType}
                  onChange={(e) => updateField('imageType', e.target.value)}
                >
                  <MenuItem value="">Select Image Type...</MenuItem>
                  <MenuItem value="Panchromatic CL Image">Panchromatic CL Image</MenuItem>
                  <MenuItem value="Wavelength Filtered CL Image">
                    Wavelength Filtered CL Image
                  </MenuItem>
                </TextField>
              )}

            {/* Conditional Image Type for SEM FIB-SEM */}
            {formData.instrumentType === 'Scanning Electron Microscopy (SEM)' &&
              formData.dataType === 'Focused Ion Beam Scanning Electron Microscopy (FIB-SEM)' && (
                <TextField
                  fullWidth
                  required
                  select
                  label="Image Type"
                  value={formData.imageType}
                  onChange={(e) => updateField('imageType', e.target.value)}
                >
                  <MenuItem value="">Select Image Type...</MenuItem>
                  <MenuItem value="FIB Imaging">FIB Imaging</MenuItem>
                </TextField>
              )}

            {/* Conditional Image Type for Electron Microprobe CL */}
            {formData.instrumentType === 'Electron Microprobe' &&
              formData.dataType === 'Cathodoluminescence (CL)' && (
                <TextField
                  fullWidth
                  required
                  select
                  label="Image Type"
                  value={formData.imageType}
                  onChange={(e) => updateField('imageType', e.target.value)}
                >
                  <MenuItem value="">Select Image Type...</MenuItem>
                  <MenuItem value="Panchromatic SEM-CL Image">Panchromatic SEM-CL Image</MenuItem>
                  <MenuItem value="Wavelength Filtered SEM-CL Image">
                    Wavelength Filtered SEM-CL Image
                  </MenuItem>
                </TextField>
              )}

            {/* Auto-set imageType for certain data types that don't need a separate image type dropdown */}
            {formData.instrumentType === 'Transmission Electron Microscopy (TEM)' &&
              formData.dataType &&
              !['Electron Diffraction', 'Energy Dispersive X-ray Spectroscopy (EDS)'].includes(
                formData.dataType
              ) && (
                <Typography
                  variant="body2"
                  sx={{
                    color: 'text.secondary',
                    mt: 1
                  }}>
                  Image Type: {formData.dataType}
                </Typography>
              )}

            {formData.instrumentType === 'Scanning Transmission Electron Microscopy (STEM)' &&
              formData.dataType &&
              !['Energy Dispersive X-ray Spectroscopy (EDS)', 'Cathodoluminescence (CL)'].includes(
                formData.dataType
              ) && (
                <Typography
                  variant="body2"
                  sx={{
                    color: 'text.secondary',
                    mt: 1
                  }}>
                  Image Type: {formData.dataType}
                </Typography>
              )}

            {formData.instrumentType === 'Scanning Electron Microscopy (SEM)' &&
              formData.dataType &&
              ![
                'Electron Backscatter Diffraction (EBSD)',
                'Energy Dispersive X-ray Spectroscopy (EDS)',
                'Wavelength-dispersive X-ray spectroscopy (WDS)',
                'Cathodoluminescence (CL)',
                'Focused Ion Beam Scanning Electron Microscopy (FIB-SEM)',
              ].includes(formData.dataType) && (
                <Typography
                  variant="body2"
                  sx={{
                    color: 'text.secondary',
                    mt: 1
                  }}>
                  Image Type: {formData.dataType}
                </Typography>
              )}

            {formData.instrumentType === 'Electron Microprobe' &&
              formData.dataType &&
              ![
                'Energy Dispersive X-ray Spectroscopy (EDS)',
                'Wavelength-dispersive X-ray spectroscopy (WDS)',
                'Cathodoluminescence (CL)',
              ].includes(formData.dataType) && (
                <Typography
                  variant="body2"
                  sx={{
                    color: 'text.secondary',
                    mt: 1
                  }}>
                  Image Type: {formData.dataType}
                </Typography>
              )}

            {/* Periodic Table Element Picker for EDS/WDS */}
            {/* TEM + EDS */}
            {formData.instrumentType === 'Transmission Electron Microscopy (TEM)' &&
              formData.dataType === 'Energy Dispersive X-ray Spectroscopy (EDS)' && (
                <Box>
                  <TextField
                    fullWidth
                    required
                    label="Image Type(s)"
                    value={formData.imageType}
                    helperText="Click 'Select Element(s) from Periodic Table' to choose elements"
                    slotProps={{
                      input: { readOnly: true }
                    }}
                  />
                  <Button
                    variant="outlined"
                    onClick={() => setShowPeriodicTable(true)}
                    sx={{ mt: 1 }}
                  >
                    Select Element(s) from Periodic Table
                  </Button>
                </Box>
              )}

            {/* STEM + EDS */}
            {formData.instrumentType === 'Scanning Transmission Electron Microscopy (STEM)' &&
              formData.dataType === 'Energy Dispersive X-ray Spectroscopy (EDS)' && (
                <Box>
                  <TextField
                    fullWidth
                    required
                    label="Image Type(s)"
                    value={formData.imageType}
                    helperText="Click 'Select Element(s) from Periodic Table' to choose elements"
                    slotProps={{
                      input: { readOnly: true }
                    }}
                  />
                  <Button
                    variant="outlined"
                    onClick={() => setShowPeriodicTable(true)}
                    sx={{ mt: 1 }}
                  >
                    Select Element(s) from Periodic Table
                  </Button>
                </Box>
              )}

            {/* SEM + EDS or WDS */}
            {formData.instrumentType === 'Scanning Electron Microscopy (SEM)' &&
              (formData.dataType === 'Energy Dispersive X-ray Spectroscopy (EDS)' ||
                formData.dataType === 'Wavelength-dispersive X-ray spectroscopy (WDS)') && (
                <Box>
                  <TextField
                    fullWidth
                    required
                    label="Image Type(s)"
                    value={formData.imageType}
                    helperText="Click 'Select Element(s) from Periodic Table' to choose elements"
                    slotProps={{
                      input: { readOnly: true }
                    }}
                  />
                  <Button
                    variant="outlined"
                    onClick={() => setShowPeriodicTable(true)}
                    sx={{ mt: 1 }}
                  >
                    Select Element(s) from Periodic Table
                  </Button>
                </Box>
              )}

            {/* Electron Microprobe + EDS or WDS */}
            {formData.instrumentType === 'Electron Microprobe' &&
              (formData.dataType === 'Energy Dispersive X-ray Spectroscopy (EDS)' ||
                formData.dataType === 'Wavelength-dispersive X-ray spectroscopy (WDS)') && (
                <Box>
                  <TextField
                    fullWidth
                    required
                    label="Image Type(s)"
                    value={formData.imageType}
                    helperText="Click 'Select Element(s) from Periodic Table' to choose elements"
                    slotProps={{
                      input: { readOnly: true }
                    }}
                  />
                  <Button
                    variant="outlined"
                    onClick={() => setShowPeriodicTable(true)}
                    sx={{ mt: 1 }}
                  >
                    Select Element(s) from Periodic Table
                  </Button>
                </Box>
              )}
          </Stack>
        );

      case 'instrument-data':
        const showDetectors = [
          'Transmission Electron Microscopy (TEM)',
          'Scanning Transmission Electron Microscopy (STEM)',
          'Scanning Electron Microscopy (SEM)',
          'Electron Microprobe',
        ].includes(formData.instrumentType);

        return (
          <Stack spacing={2}>
            <Typography variant="body2" sx={{
              color: 'text.secondary'
            }}>
              Instrument Type: {formData.instrumentType}
            </Typography>

            <TextField
              fullWidth
              label="Instrument Brand"
              placeholder="e.g., FEI, JEOL, Zeiss"
              value={formData.instrumentBrand}
              onChange={(e) => updateField('instrumentBrand', e.target.value)}
            />

            <TextField
              fullWidth
              label="Instrument Model"
              placeholder="e.g., Quanta 650, JEM-2100"
              value={formData.instrumentModel}
              onChange={(e) => updateField('instrumentModel', e.target.value)}
            />

            <Box sx={{ display: 'flex', gap: 2 }}>
              <TextField
                fullWidth
                label="University"
                value={formData.university}
                onChange={(e) => updateField('university', e.target.value)}
              />
              <TextField
                fullWidth
                label="Laboratory"
                value={formData.laboratory}
                onChange={(e) => updateField('laboratory', e.target.value)}
              />
            </Box>

            <Box sx={{ display: 'flex', gap: 2 }}>
              <TextField
                fullWidth
                label="Data Collection Software"
                value={formData.dataCollectionSoftware}
                onChange={(e) => updateField('dataCollectionSoftware', e.target.value)}
              />
              <TextField
                fullWidth
                label="Version"
                value={formData.dataCollectionSoftwareVersion}
                onChange={(e) => updateField('dataCollectionSoftwareVersion', e.target.value)}
              />
            </Box>

            <Box sx={{ display: 'flex', gap: 2 }}>
              <TextField
                fullWidth
                label="Post Processing Software"
                value={formData.postProcessingSoftware}
                onChange={(e) => updateField('postProcessingSoftware', e.target.value)}
              />
              <TextField
                fullWidth
                label="Version"
                value={formData.postProcessingSoftwareVersion}
                onChange={(e) => updateField('postProcessingSoftwareVersion', e.target.value)}
              />
            </Box>

            {showDetectors && (
              <>
                <TextField
                  fullWidth
                  label="Filament Type"
                  placeholder="e.g., W, LaB6, Field Emission"
                  value={formData.filamentType}
                  onChange={(e) => updateField('filamentType', e.target.value)}
                />

                <Typography variant="h6" sx={{ mt: 2 }}>
                  Detectors
                </Typography>

                {detectors.map((detector, index) => (
                  <Box key={index} sx={{ display: 'flex', gap: 2, alignItems: 'flex-start' }}>
                    <TextField
                      fullWidth
                      label="Type"
                      placeholder="e.g., EBSD, Spectrometer"
                      value={detector.type}
                      onChange={(e) => updateDetector(index, 'type', e.target.value)}
                    />
                    <TextField
                      fullWidth
                      label="Make"
                      placeholder="e.g., Oxford"
                      value={detector.make}
                      onChange={(e) => updateDetector(index, 'make', e.target.value)}
                    />
                    <TextField
                      fullWidth
                      label="Model"
                      placeholder="e.g., Nordlys"
                      value={detector.model}
                      onChange={(e) => updateDetector(index, 'model', e.target.value)}
                    />
                    {detectors.length > 1 && (
                      <Button
                        variant="outlined"
                        color="error"
                        onClick={() => removeDetector(index)}
                        sx={{ minWidth: '100px' }}
                      >
                        Remove
                      </Button>
                    )}
                  </Box>
                ))}

                <Button variant="outlined" onClick={addDetector} sx={{ alignSelf: 'center' }}>
                  Add Additional Detector
                </Button>
              </>
            )}

            <TextField
              fullWidth
              multiline
              rows={4}
              label="Instrument Notes"
              value={formData.instrumentNotes}
              onChange={(e) => updateField('instrumentNotes', e.target.value)}
            />
          </Stack>
        );

      case 'instrument-settings':
        // Instrument Settings - only shown for non-optical instruments
        return (
          <Stack spacing={2}>
            {/* TEM Settings */}
            {formData.instrumentType === 'Transmission Electron Microscopy (TEM)' && (
              <>
                <Typography variant="h6">TEM Settings</Typography>
                <TextField
                  fullWidth
                  label="Acceleration Voltage"
                  value={formData.accelerationVoltage}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val))
                      updateField('accelerationVoltage', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          kV
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Beam Current"
                  value={formData.beamCurrent}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('beamCurrent', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          nA
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Spot Size"
                  value={formData.spotSize}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('spotSize', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          um
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Aperture"
                  value={formData.aperture}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('aperture', val);
                  }}
                />
                <TextField
                  fullWidth
                  label="Camera Length"
                  value={formData.cameraLength}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('cameraLength', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          mm
                        </Typography>
                      ),
                    }
                  }}
                />

                {/* EDS Settings for TEM */}
                {formData.dataType === 'Energy Dispersive X-ray Spectroscopy (EDS)' && (
                  <>
                    <Divider sx={{ my: 2 }} />
                    <Typography variant="h6">EDS Settings</Typography>
                    <TextField
                      fullWidth
                      label="Step Size"
                      value={formData.stepSize}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('stepSize', val);
                      }}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              um
                            </Typography>
                          ),
                        }
                      }}
                    />
                    <TextField
                      fullWidth
                      label="Analysis Dwell Time (/pixel)"
                      value={formData.analysisDwellTime}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val))
                          updateField('analysisDwellTime', val);
                      }}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              ms
                            </Typography>
                          ),
                        }
                      }}
                    />
                    <TextField
                      fullWidth
                      label="Dead Time"
                      value={formData.deadTime}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('deadTime', val);
                      }}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              ms
                            </Typography>
                          ),
                        }
                      }}
                    />
                    <TextField
                      fullWidth
                      multiline
                      rows={3}
                      label="Calibration / Standard Notes"
                      value={formData.calibrationStandardNotes}
                      onChange={(e) => updateField('calibrationStandardNotes', e.target.value)}
                    />
                  </>
                )}

                {/* CL Settings for TEM */}
                {formData.dataType === 'Cathodoluminescence (CL)' && (
                  <>
                    <Divider sx={{ my: 2 }} />
                    <Typography variant="h6">CL Settings</Typography>
                    <TextField
                      fullWidth
                      select
                      label="Color"
                      value={formData.clColor}
                      onChange={(e) => {
                        updateField('clColor', e.target.value);
                        if (e.target.value !== 'Color CL') {
                          updateField('rgbCheck', []);
                        }
                      }}
                    >
                      <MenuItem value="">Select...</MenuItem>
                      <MenuItem value="Color CL">Color CL</MenuItem>
                      <MenuItem value="Panchromatic (greyscale)">Panchromatic (greyscale)</MenuItem>
                    </TextField>
                    {formData.clColor === 'Color CL' && (
                      <FormGroup row>
                        <FormControlLabel
                          control={
                            <Checkbox
                              checked={formData.rgbCheck.includes('R')}
                              onChange={(e) => {
                                const newCheck = e.target.checked
                                  ? [...formData.rgbCheck, 'R']
                                  : formData.rgbCheck.filter((c) => c !== 'R');
                                updateField('rgbCheck', newCheck);
                              }}
                            />
                          }
                          label="Red"
                        />
                        <FormControlLabel
                          control={
                            <Checkbox
                              checked={formData.rgbCheck.includes('G')}
                              onChange={(e) => {
                                const newCheck = e.target.checked
                                  ? [...formData.rgbCheck, 'G']
                                  : formData.rgbCheck.filter((c) => c !== 'G');
                                updateField('rgbCheck', newCheck);
                              }}
                            />
                          }
                          label="Green"
                        />
                        <FormControlLabel
                          control={
                            <Checkbox
                              checked={formData.rgbCheck.includes('B')}
                              onChange={(e) => {
                                const newCheck = e.target.checked
                                  ? [...formData.rgbCheck, 'B']
                                  : formData.rgbCheck.filter((c) => c !== 'B');
                                updateField('rgbCheck', newCheck);
                              }}
                            />
                          }
                          label="Blue"
                        />
                      </FormGroup>
                    )}
                  </>
                )}
              </>
            )}

            {/* STEM Settings */}
            {formData.instrumentType === 'Scanning Transmission Electron Microscopy (STEM)' && (
              <>
                <Typography variant="h6">STEM Settings</Typography>
                <TextField
                  fullWidth
                  label="Acceleration Voltage"
                  value={formData.accelerationVoltage}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val))
                      updateField('accelerationVoltage', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          kV
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Beam Current"
                  value={formData.beamCurrent}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('beamCurrent', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          nA
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Spot Size"
                  value={formData.spotSize}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('spotSize', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          um
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Aperture"
                  value={formData.aperture}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('aperture', val);
                  }}
                />
                <TextField
                  fullWidth
                  label="Camera Length"
                  value={formData.cameraLength}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('cameraLength', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          mm
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Camera Binning"
                  value={formData.cameraBinning}
                  onChange={(e) => updateField('cameraBinning', e.target.value)}
                />
                <TextField
                  fullWidth
                  label="Dwell Time"
                  value={formData.dwellTime}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('dwellTime', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          s
                        </Typography>
                      ),
                    }
                  }}
                />

                {/* EELS Settings for STEM */}
                {formData.dataType === 'Electron Energy Loss Spectroscopy (EELS)' && (
                  <>
                    <Divider sx={{ my: 2 }} />
                    <Typography variant="h6">EELS Settings</Typography>
                    <TextField
                      fullWidth
                      label="Energy Loss"
                      value={formData.energyLoss}
                      onChange={(e) => updateField('energyLoss', e.target.value)}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              eV
                            </Typography>
                          ),
                        }
                      }}
                    />
                  </>
                )}

                {/* EDS Settings for STEM */}
                {formData.dataType === 'Energy Dispersive X-ray Spectroscopy (EDS)' && (
                  <>
                    <Divider sx={{ my: 2 }} />
                    <Typography variant="h6">EDS Settings</Typography>
                    <TextField
                      fullWidth
                      label="Step Size"
                      value={formData.stepSize}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('stepSize', val);
                      }}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              um
                            </Typography>
                          ),
                        }
                      }}
                    />
                    <TextField
                      fullWidth
                      label="Analysis Dwell Time (/pixel)"
                      value={formData.analysisDwellTime}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val))
                          updateField('analysisDwellTime', val);
                      }}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              ms
                            </Typography>
                          ),
                        }
                      }}
                    />
                    <TextField
                      fullWidth
                      label="Dead Time"
                      value={formData.deadTime}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('deadTime', val);
                      }}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              ms
                            </Typography>
                          ),
                        }
                      }}
                    />
                    <TextField
                      fullWidth
                      multiline
                      rows={3}
                      label="Calibration / Standard Notes"
                      value={formData.calibrationStandardNotes}
                      onChange={(e) => updateField('calibrationStandardNotes', e.target.value)}
                    />
                  </>
                )}

                {/* CL Settings for STEM */}
                {formData.dataType === 'Cathodoluminescence (CL)' && (
                  <>
                    <Divider sx={{ my: 2 }} />
                    <Typography variant="h6">CL Settings</Typography>
                    <TextField
                      fullWidth
                      select
                      label="Color"
                      value={formData.clColor}
                      onChange={(e) => {
                        updateField('clColor', e.target.value);
                        if (e.target.value !== 'Color CL') {
                          updateField('rgbCheck', []);
                        }
                      }}
                    >
                      <MenuItem value="">Select...</MenuItem>
                      <MenuItem value="Color CL">Color CL</MenuItem>
                      <MenuItem value="Panchromatic (greyscale)">Panchromatic (greyscale)</MenuItem>
                    </TextField>
                    {formData.clColor === 'Color CL' && (
                      <FormGroup row>
                        <FormControlLabel
                          control={
                            <Checkbox
                              checked={formData.rgbCheck.includes('R')}
                              onChange={(e) => {
                                const newCheck = e.target.checked
                                  ? [...formData.rgbCheck, 'R']
                                  : formData.rgbCheck.filter((c) => c !== 'R');
                                updateField('rgbCheck', newCheck);
                              }}
                            />
                          }
                          label="Red"
                        />
                        <FormControlLabel
                          control={
                            <Checkbox
                              checked={formData.rgbCheck.includes('G')}
                              onChange={(e) => {
                                const newCheck = e.target.checked
                                  ? [...formData.rgbCheck, 'G']
                                  : formData.rgbCheck.filter((c) => c !== 'G');
                                updateField('rgbCheck', newCheck);
                              }}
                            />
                          }
                          label="Green"
                        />
                        <FormControlLabel
                          control={
                            <Checkbox
                              checked={formData.rgbCheck.includes('B')}
                              onChange={(e) => {
                                const newCheck = e.target.checked
                                  ? [...formData.rgbCheck, 'B']
                                  : formData.rgbCheck.filter((c) => c !== 'B');
                                updateField('rgbCheck', newCheck);
                              }}
                            />
                          }
                          label="Blue"
                        />
                      </FormGroup>
                    )}
                  </>
                )}
              </>
            )}

            {/* SEM Settings */}
            {formData.instrumentType === 'Scanning Electron Microscopy (SEM)' && (
              <>
                <Typography variant="h6">SEM Settings</Typography>
                <TextField
                  fullWidth
                  label="Acceleration Voltage"
                  value={formData.accelerationVoltage}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val))
                      updateField('accelerationVoltage', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          kV
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Beam Current"
                  value={formData.beamCurrent}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('beamCurrent', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          nA
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Spot Size"
                  value={formData.spotSize}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('spotSize', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          um
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Working Distance"
                  value={formData.workingDistance}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('workingDistance', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          mm
                        </Typography>
                      ),
                    }
                  }}
                />

                {/* EDS/WDS Settings for SEM */}
                {(formData.dataType === 'Energy Dispersive X-ray Spectroscopy (EDS)' ||
                  formData.dataType === 'Wavelength-dispersive X-ray spectroscopy (WDS)') && (
                  <>
                    <Divider sx={{ my: 2 }} />
                    <Typography variant="h6">
                      {formData.dataType === 'Energy Dispersive X-ray Spectroscopy (EDS)'
                        ? 'EDS'
                        : 'WDS'}{' '}
                      Settings
                    </Typography>
                    <TextField
                      fullWidth
                      label="Step Size"
                      value={formData.stepSize}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('stepSize', val);
                      }}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              um
                            </Typography>
                          ),
                        }
                      }}
                    />
                    <TextField
                      fullWidth
                      label="Analysis Dwell Time (/pixel)"
                      value={formData.analysisDwellTime}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val))
                          updateField('analysisDwellTime', val);
                      }}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              ms
                            </Typography>
                          ),
                        }
                      }}
                    />
                    <TextField
                      fullWidth
                      label="Dead Time"
                      value={formData.deadTime}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('deadTime', val);
                      }}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              ms
                            </Typography>
                          ),
                        }
                      }}
                    />
                    <TextField
                      fullWidth
                      multiline
                      rows={3}
                      label="Calibration / Standard Notes"
                      value={formData.calibrationStandardNotes}
                      onChange={(e) => updateField('calibrationStandardNotes', e.target.value)}
                    />
                  </>
                )}

                {/* EBSD Settings for SEM */}
                {formData.dataType === 'Electron Backscatter Diffraction (EBSD)' && (
                  <>
                    <Divider sx={{ my: 2 }} />
                    <Typography variant="h6">EBSD Settings</Typography>
                    <TextField
                      fullWidth
                      label="Step Size"
                      value={formData.stepSize}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('stepSize', val);
                      }}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              um
                            </Typography>
                          ),
                        }
                      }}
                    />
                    <TextField
                      fullWidth
                      multiline
                      rows={3}
                      label="Notes on Crystal Structures Used"
                      value={formData.notesOnCrystalStructuresUsed}
                      onChange={(e) => updateField('notesOnCrystalStructuresUsed', e.target.value)}
                    />
                  </>
                )}
              </>
            )}

            {/* Electron Microprobe Settings */}
            {formData.instrumentType === 'Electron Microprobe' && (
              <>
                <Typography variant="h6">Electron Microprobe Settings</Typography>
                <TextField
                  fullWidth
                  label="Acceleration Voltage"
                  value={formData.accelerationVoltage}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val))
                      updateField('accelerationVoltage', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          kV
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Beam Current"
                  value={formData.beamCurrent}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('beamCurrent', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          nA
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Spot Size"
                  value={formData.spotSize}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('spotSize', val);
                  }}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          um
                        </Typography>
                      ),
                    }
                  }}
                />

                {(formData.dataType === 'Energy Dispersive X-ray Spectroscopy (EDS)' ||
                  formData.dataType === 'Wavelength-dispersive X-ray spectroscopy (WDS)') && (
                  <>
                    <Divider sx={{ my: 2 }} />
                    <Typography variant="h6">
                      {formData.dataType === 'Energy Dispersive X-ray Spectroscopy (EDS)'
                        ? 'EDS'
                        : 'WDS'}{' '}
                      Settings
                    </Typography>
                    <TextField
                      fullWidth
                      label="Step Size"
                      value={formData.stepSize}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val)) updateField('stepSize', val);
                      }}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Typography variant="body2" sx={{ ml: 1 }}>
                              um
                            </Typography>
                          ),
                        }
                      }}
                    />
                    <TextField
                      fullWidth
                      multiline
                      rows={3}
                      label="Calibration / Standard Notes"
                      value={formData.calibrationStandardNotes}
                      onChange={(e) => updateField('calibrationStandardNotes', e.target.value)}
                    />
                  </>
                )}
              </>
            )}

            {/* FTIR Settings */}
            {formData.instrumentType === 'Fourier Transform Infrared Spectroscopy (FTIR)' && (
              <>
                <Typography variant="h6">FTIR Settings</Typography>
                <TextField
                  fullWidth
                  label="Scan Time"
                  value={formData.scanTime}
                  onChange={(e) => updateField('scanTime', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          s
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Resolution"
                  value={formData.resolution}
                  onChange={(e) => updateField('resolution', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          cm⁻¹
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Spectral Resolution"
                  value={formData.spectralResolution}
                  onChange={(e) => updateField('spectralResolution', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          cm⁻¹
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Wavenumber Range"
                  value={formData.wavenumberRange}
                  onChange={(e) => updateField('wavenumberRange', e.target.value)}
                  placeholder="e.g., 4000-400"
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          cm⁻¹
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Averaging (number of scans)"
                  value={formData.averaging}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*$/.test(val)) updateField('averaging', val);
                  }}
                />
                <TextField
                  fullWidth
                  label="Spatial Resolution"
                  value={formData.spatialResolution}
                  onChange={(e) => updateField('spatialResolution', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          um
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  multiline
                  rows={3}
                  label="Background Correction: Frequency and Notes"
                  value={formData.backgroundCorrectionFrequencyAndNotes}
                  onChange={(e) =>
                    updateField('backgroundCorrectionFrequencyAndNotes', e.target.value)
                  }
                />
              </>
            )}

            {/* Raman Spectroscopy Settings */}
            {formData.instrumentType === 'Raman Spectroscopy' && (
              <>
                <Typography variant="h6">Raman Spectroscopy Settings</Typography>
                <TextField
                  fullWidth
                  label="Excitation Wavelength"
                  value={formData.excitationWavelength}
                  onChange={(e) => updateField('excitationWavelength', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          nm
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Laser Power"
                  value={formData.laserPower}
                  onChange={(e) => updateField('laserPower', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          mW
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Diffraction Grating"
                  value={formData.diffractionGrating}
                  onChange={(e) => updateField('diffractionGrating', e.target.value)}
                  placeholder="e.g., 600 lines/mm"
                />
                <TextField
                  fullWidth
                  label="Integration Time"
                  value={formData.integrationTime}
                  onChange={(e) => updateField('integrationTime', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          s
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Objective"
                  value={formData.objective}
                  onChange={(e) => updateField('objective', e.target.value)}
                  placeholder="e.g., 50x, 100x"
                />
                <TextField
                  fullWidth
                  label="Spatial Resolution"
                  value={formData.spatialResolution}
                  onChange={(e) => updateField('spatialResolution', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          um
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  multiline
                  rows={3}
                  label="Calibration Notes"
                  value={formData.calibrationStandardNotes}
                  onChange={(e) => updateField('calibrationStandardNotes', e.target.value)}
                />
              </>
            )}

            {/* AFM Settings */}
            {formData.instrumentType === 'Atomic Force Microscopy (AFM)' && (
              <>
                <Typography variant="h6">AFM Settings</Typography>
                <TextField
                  fullWidth
                  select
                  label="Atomic Mode"
                  value={formData.atomicMode}
                  onChange={(e) => updateField('atomicMode', e.target.value)}
                >
                  <MenuItem value="">Select...</MenuItem>
                  <MenuItem value="Contact">Contact</MenuItem>
                  <MenuItem value="Non-Contact">Non-Contact</MenuItem>
                  <MenuItem value="Tapping">Tapping</MenuItem>
                </TextField>
                <TextField
                  fullWidth
                  label="Cantilever Stiffness"
                  value={formData.cantileverStiffness}
                  onChange={(e) => updateField('cantileverStiffness', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          N/m
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Tip Diameter"
                  value={formData.tipDiameter}
                  onChange={(e) => updateField('tipDiameter', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          nm
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Operating Frequency"
                  value={formData.operatingFrequency}
                  onChange={(e) => updateField('operatingFrequency', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          kHz
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Scan Dimensions"
                  value={formData.scanDimensions}
                  onChange={(e) => updateField('scanDimensions', e.target.value)}
                  placeholder="e.g., 512x512"
                />
                <TextField
                  fullWidth
                  label="Scan Area"
                  value={formData.scanArea}
                  onChange={(e) => updateField('scanArea', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          um²
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Temperature of Room"
                  value={formData.temperatureOfRoom}
                  onChange={(e) => updateField('temperatureOfRoom', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          °C
                        </Typography>
                      ),
                    }
                  }}
                />
                <TextField
                  fullWidth
                  label="Relative Humidity"
                  value={formData.relativeHumidity}
                  onChange={(e) => updateField('relativeHumidity', e.target.value)}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography variant="body2" sx={{ ml: 1 }}>
                          %
                        </Typography>
                      ),
                    }
                  }}
                />
              </>
            )}
          </Stack>
        );

      case 'metadata':
        // Micrograph Metadata - always shown
        return renderMetadataStep();

      case 'orientation':
        // Micrograph Orientation - reference micrographs only
        return renderOrientationStep();

      case 'scale-method':
        // Scale Method Selection - reference micrographs only
        return (
          <Stack spacing={3}>
            <Typography variant="body2" sx={{
              color: 'text.secondary'
            }}>
              How do you wish to set the scale?
            </Typography>
            <RadioGroup
              value={formData.scaleMethod}
              onChange={(e) => updateField('scaleMethod', e.target.value)}
            >
              <FormControlLabel
                value="Trace Scale Bar"
                control={<Radio />}
                label="Trace Scale Bar"
              />
              <Typography
                variant="caption"
                sx={{
                  color: 'text.secondary',
                  ml: 4,
                  mt: -1,
                  mb: 2
                }}>
                Draw a line over the scale bar in the micrograph (most accurate)
              </Typography>

              <FormControlLabel
                value="Pixel Conversion Factor"
                control={<Radio />}
                label="Pixel Conversion Factor"
              />
              <Typography
                variant="caption"
                sx={{
                  color: 'text.secondary',
                  ml: 4,
                  mt: -1,
                  mb: 2
                }}>
                Enter the number of pixels per unit directly
              </Typography>

              <FormControlLabel
                value="Provide Width/Height of Image"
                control={<Radio />}
                label="Provide Width/Height of Image"
              />
              <Typography
                variant="caption"
                sx={{
                  color: 'text.secondary',
                  ml: 4,
                  mt: -1,
                  mb: 2
                }}>
                Enter the physical dimensions of the entire image
              </Typography>
            </RadioGroup>
          </Stack>
        );

      case 'scale-input':
        // Scale Input - reference micrographs only
        return renderScaleInputStep();

      case 'location-method':
        // Location Method - associated micrographs only
        return renderLocationMethodStep();

      case 'assoc-scale-method':
        // Scale Method - associated micrographs only
        return renderAssociatedScaleMethodStep();

      case 'location-placement':
        // Location & Scale Placement - associated micrographs only
        return renderLocationPlacementStep();

      default:
        return null;
    }
  };

  return (
    <>
      <Dialog
        open={isOpen}
        onClose={(_event, reason) => {
          if (reason !== 'backdropClick' && reason !== 'escapeKeyDown') {
            requestCancel();
          }
        }}
        maxWidth="md"
        fullWidth
        transitionDuration={300}
        slots={{
          transition: Grow
        }}
      >
        <DialogTitle>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>{parentMicrographId ? 'New Associated Micrograph' : 'New Reference Micrograph'}</span>
            {thumbnailUrl && formData.micrographFileName && (
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1,
                  ml: 2,
                }}
              >
                <Typography
                  variant="body2"
                  sx={{
                    color: 'text.secondary',
                    maxWidth: 200,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {formData.micrographFileName}
                </Typography>
                <Box
                  component="img"
                  src={thumbnailUrl}
                  alt="Micrograph preview"
                  sx={{
                    width: 48,
                    height: 48,
                    objectFit: 'cover',
                    borderRadius: 1,
                    border: '1px solid',
                    borderColor: 'divider',
                  }}
                />
              </Box>
            )}
          </Box>
        </DialogTitle>
        <DialogContent>
          <WizardProgress
            currentStep={activeStep}
            totalSteps={steps.length}
            stepLabel={currentStepConfig?.label || ''}
          />
          <Box sx={{ mt: 2, mb: 1 }}>{renderStepContent()}</Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={requestCancel} disabled={isRotating}>Cancel</Button>
          {activeStep > 0 && (
            <Button onClick={handleBack} disabled={isRotating}>
              Back
            </Button>
          )}
          {activeStep < steps.length - 1 ? (
            <Button variant="contained" onClick={handleNext} disabled={!canProceed() || isRotating}>
              {isRotating ? 'Rotating…' : 'Next'}
            </Button>
          ) : (
            <Button
              variant="contained"
              onClick={handleFinish}
              disabled={!canProceed() || isCreating}
            >
              {isCreating
                ? (originalsProgress && originalsProgress.done < originalsProgress.total
                  ? `Adding original images (${originalsProgress.done + 1} of ${originalsProgress.total})…`
                  : 'Creating…')
                : 'Finish'}
            </Button>
          )}
        </DialogActions>
      </Dialog>

      {/* Periodic Table Modal */}
      <PeriodicTableModal
        isOpen={showPeriodicTable}
        onClose={() => setShowPeriodicTable(false)}
        onSelectElements={(elements) => {
          // Join elements with ", " as per legacy app (straboMicroUtil.implode)
          updateField('imageType', elements.join(', '));
        }}
        initialSelection={
          formData.imageType ? formData.imageType.split(', ').filter((e) => e.trim() !== '') : []
        }
      />

      <InstrumentDatabaseDialog
        isOpen={showInstrumentDatabase}
        onClose={() => setShowInstrumentDatabase(false)}
        onSelect={handleInstrumentFromDatabase}
      />

      {/* Affine Registration Modal for 3-Point Registration */}
      {parentMicrographId && formData.micrographFilePath && (
        <AffineRegistrationModal
          open={showAffineRegistration}
          onClose={() => setShowAffineRegistration(false)}
          parentMicrographId={parentMicrographId}
          overlayImagePath={formData.micrographFilePath}
          overlayWidth={formData.micrographWidth}
          overlayHeight={formData.micrographHeight}
          existingControlPoints={formData.affineControlPoints ?? undefined}
          onApply={(matrix, controlPoints, boundsOffset, transformedWidth, transformedHeight, tileHash) => {
            setFormData((prev) => ({
              ...prev,
              affineMatrix: matrix,
              affineControlPoints: controlPoints,
              affineBoundsOffset: boundsOffset,
              affineTransformedWidth: transformedWidth,
              affineTransformedHeight: transformedHeight,
              affineTileHash: tileHash,
            }));
            setShowAffineRegistration(false);
          }}
        />
      )}

      {/* Loading Overlay for Image Conversion */}
      {isLoadingPreview && conversionProgress && (
        <Box
          sx={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.7)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            gap: 3,
          }}
        >
          <CircularProgress size={60} />
          <Typography variant="h6" color="white">
            Converting Image...
          </Typography>
          <Typography variant="body1" color="white">
            {conversionProgress.percent}%
          </Typography>
          <Typography variant="body2" color="white" sx={{ opacity: 0.8 }}>
            {conversionProgress.stage === 'reading' && 'Reading TIFF file...'}
            {conversionProgress.stage === 'converting' && 'Optimizing Large Image...'}
            {conversionProgress.stage === 'complete' && 'Loading preview...'}
          </Typography>
          <Typography variant="caption" color="white" sx={{ opacity: 0.6 }}>
            Large TIFF files may take a minute to process
          </Typography>
        </Box>
      )}

      {/* "Stitch Images...": the Image Stitcher makes this micrograph's image */}
      <ImageStitcherDialog
        open={isOpen && showStitcher}
        purpose="pick"
        onClose={() => setShowStitcher(false)}
        onUse={(stitched) => {
          void loadChosenImage(stitched.path, stitched);
        }}
      />

      {/* Cancel with a mosaic as the image */}
      <DiscardMosaicDialog
        open={isOpen && confirmDiscardMosaic}
        mosaic={mosaic}
        onKeepWorking={() => setConfirmDiscardMosaic(false)}
        onLeave={() => void handleCancel()}
      />
    </>
  );
};
