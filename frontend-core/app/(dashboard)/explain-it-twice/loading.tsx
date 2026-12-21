import { SegmentedLoader } from '@/components/ui/SegmentedLoader';

export default function ExplainItTwiceLoading(): React.JSX.Element {
  return (
    <SegmentedLoader
      message="Loading Explain It Twice..."
      subtitle="Preparing a randomized concurrency reasoning scenario..."
      fullScreen
    />
  );
}
