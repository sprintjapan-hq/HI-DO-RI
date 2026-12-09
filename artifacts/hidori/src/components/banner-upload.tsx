import { useRef, useState } from "react";
import { Image, Loader2, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { BannerImage } from "@/components/banner-image";
import { toast } from "sonner";

interface BannerUploadProps {
  pollTitle: string;
  currentBannerUrl?: string;
  onUpload: (file: File) => Promise<void>;
  onDelete?: () => Promise<void>;
  isUploading?: boolean;
  showPreviewLabel?: boolean;
}

const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_SIZE_MB = 5;
const MAX_SIZE_BYTES = MAX_SIZE_MB * 1024 * 1024;

export function BannerUpload({
  pollTitle,
  currentBannerUrl,
  onUpload,
  onDelete,
  isUploading = false,
  showPreviewLabel = false,
}: BannerUploadProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = useState<string | undefined>(currentBannerUrl);

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validate file type
    if (!ACCEPTED_TYPES.includes(file.type)) {
      toast.error("この形式の画像は使えません。JPEG・PNG・WebPの画像を選んでください。");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    // Validate file size
    if (file.size > MAX_SIZE_BYTES) {
      toast.error("画像のサイズが大きすぎます。5MB以下の画像を選んでください。");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    // Show preview
    const reader = new FileReader();
    reader.onload = (event) => {
      setPreviewUrl(event.target?.result as string);
    };
    reader.readAsDataURL(file);

    // Upload
    try {
      await onUpload(file);
    } catch (error) {
      setPreviewUrl(currentBannerUrl);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleDelete = async () => {
    if (!onDelete) return;
    
    if (!window.confirm("バナー画像を削除しますか？削除すると、共有ページには標準の画像が表示されます。")) {
      return;
    }

    try {
      await onDelete();
      setPreviewUrl(undefined);
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (error) {
      // Error handled by caller
    }
  };

  const displayUrl = previewUrl || "/default-banner.svg";

  return (
    <div className="space-y-3">
      <div>
        <Label className="flex items-center gap-2 text-base">
          <Image className="h-4 w-4" />
          バナー画像
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">任意</span>
        </Label>
        <p className="mt-1 text-xs text-muted-foreground">
          共有ページを開いたとき、いちばん上に表示される画像です。日程が確定したあとも表示されます。設定しない場合は、標準の画像が表示されます。
        </p>
      </div>

      <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-4">
        {showPreviewLabel && (
          <p className="text-sm font-medium text-foreground">
            参加者にはこのように表示されます。
          </p>
        )}
        <BannerImage src={displayUrl} alt={pollTitle} />

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading}
          >
            {isUploading ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Upload className="mr-2 h-4 w-4" />
            )}
            {previewUrl ? "画像を変更" : "画像を選択"}
          </Button>
          
          {previewUrl && onDelete && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleDelete}
              disabled={isUploading}
              className="text-destructive hover:text-destructive"
            >
              <Trash2 className="mr-2 h-4 w-4" />
              画像を削除
            </Button>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_TYPES.join(",")}
          onChange={handleFileSelect}
          className="hidden"
          disabled={isUploading}
        />

        <div className="space-y-1 text-xs text-muted-foreground">
          <p>JPEG・PNG・WebP、5MBまで。おすすめのサイズは1200×630です。</p>
          <p>ご自身で作った画像か、使う許可を得た画像を設定してください。人が写っている場合は、その方の了承を得てください。</p>
          <p>撮影場所などの位置情報は、アップロード時に取り除かれます。</p>
        </div>
      </div>
    </div>
  );
}
