import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearch } from "wouter";
import { useUser } from "@clerk/react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useQueryClient } from "@tanstack/react-query";
import { 
  useGetPoll, 
  useCreatePollResponse, 
  useConfirmPoll,
  getGetPollQueryKey,
  getListOrganizerPollsQueryKey,
  PollResponseAnswersItem,
  PollResponseInputAnswersItem,
  useCreateCalendarEvent,
} from "@workspace/api-client-react";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Loader2, Copy, Check, Users, Calendar, Download, ArrowRight, LockKeyhole, Pencil, Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/events";
import { buildParticipantCalendarLinks } from "@/lib/calendar-links";
import { needsGoogleCalendarReconnect } from "@/lib/google-calendar-error";
import { CalendarConnection } from "@/components/calendar-connection";
import { BannerImage } from "@/components/banner-image";
import { BannerUpload } from "@/components/banner-upload";
import { Linkify } from "@/components/linkify";

const responseSchema = z.object({
  name: z.string().min(1, "お名前を入力してください").max(80, "80文字以内で入力してください"),
  answers: z.array(z.enum(["yes", "maybe", "no"])),
  comment: z.string().max(500, "500文字以内で入力してください").optional().nullable(),
});

type ResponseFormValues = z.infer<typeof responseSchema>;

function downloadTextFile(filename: string, contents: string, mimeType: string) {
  const blob = new Blob([contents], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const AnswerSymbol = ({ answer }: { answer: string }) => {
  if (answer === "yes") return <span className="text-primary font-bold text-lg leading-none">○</span>;
  if (answer === "maybe") return <span className="text-primary/70 text-lg leading-none">△</span>;
  if (answer === "no") return <span className="text-muted-foreground/30 text-lg leading-none">×</span>;
  return <span className="text-muted-foreground/60 text-sm leading-none" title="未回答">―</span>;
};

export default function PollView() {
  const [, setLocation] = useLocation();
  const params = useParams<{ shareId: string }>();
  const { user, isLoaded: isUserLoaded } = useUser();
  const queryClient = useQueryClient();
  // wouter v3 keeps the query string out of useLocation(); it has to be read with useSearch().
  const searchParams = new URLSearchParams(useSearch());
  const isNewlyCreated = searchParams.get("created") === "true";
  const adminKey = searchParams.get("admin") ?? "";
  
  const shareId = params.shareId || "";
  const { data: poll, isLoading, error } = useGetPoll(shareId, {
    query: {
      enabled: isUserLoaded && !!shareId,
      queryKey: [...getGetPollQueryKey(shareId), user?.id ?? "anonymous"],
    },
  });
  // Owned polls: only the logged-in owner (canManage) is an organizer.
  // Legacy polls without an owner account are still managed through the ?admin= URL.
  const isAdmin =
    poll?.canManage === true || (adminKey.length > 0 && poll?.hasOwner === false);
  const [passcode, setPasscode] = useState("");
  const [showPasscode, setShowPasscode] = useState(false);
  const [showNewPasscode, setShowNewPasscode] = useState(false);
  const [passcodeError, setPasscodeError] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [showPasscodeSettings, setShowPasscodeSettings] = useState(false);
  const [newPasscode, setNewPasscode] = useState("");
  const [passcodeSettingError, setPasscodeSettingError] = useState("");
  const deadlinePassed = !!poll?.deadline && new Date(poll.deadline).getTime() <= Date.now();
  const createResponse = useCreatePollResponse();
  const confirmPoll = useConfirmPoll({
    request: {
      headers: {
        "X-Admin-Key": adminKey,
      },
    },
  });
  const createCalendarEvent = useCreateCalendarEvent();
  const [calendarEventLink, setCalendarEventLink] = useState<string | null>(null);
  const [editingResponse, setEditingResponse] = useState<{
    id: number;
    name: string;
    candidateIds: number[];
  } | null>(null);
  const responseFormRef = useRef<HTMLFormElement>(null);
  const responseHeadingRef = useRef<HTMLHeadingElement>(null);
  const [bannerUrl, setBannerUrl] = useState<string | null>(null);
  const [showBannerEdit, setShowBannerEdit] = useState(false);
  const [isBannerUploading, setIsBannerUploading] = useState(false);
  const [isDownloadingCSV, setIsDownloadingCSV] = useState(false);

  const { register, handleSubmit, control, formState, reset } = useForm<ResponseFormValues>({
    resolver: zodResolver(responseSchema),
    defaultValues: {
      name: "",
      answers: [],
      comment: ""
    }
  });

  // Initialize form when poll data loads
  useEffect(() => {
    if (poll && !editingResponse && !formState.isDirty && formState.submitCount === 0) {
      reset({
        name: "",
        answers: poll.candidates.map(() => "yes"),
        comment: ""
      });
    }
  }, [poll, reset, formState.isDirty, formState.submitCount, editingResponse]);

  // Load banner image
  useEffect(() => {
    if (!poll) return;
    if (!poll.bannerUpdatedAt) {
      setBannerUrl(null);
      return;
    }
    const timestamp = new Date(poll.bannerUpdatedAt).getTime();
    const url = `/api/polls/${poll.shareId}/banner?v=${timestamp}`;
    setBannerUrl(url);
  }, [poll]);

  const handleBannerUpload = async (file: File) => {
    if (!poll) return;
    setIsBannerUploading(true);
    try {
      const response = await fetch(`/api/polls/${poll.shareId}/banner`, {
        method: "PUT",
        headers: {
          "Content-Type": file.type,
        },
        body: file,
      });
      
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || "アップロードに失敗しました");
      }
      
      const result = await response.json();
      setBannerUrl(`/api/polls/${poll.shareId}/banner?v=${Date.now()}`);
      toast.success("バナー画像を更新しました");
      setShowBannerEdit(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "アップロードに失敗しました";
      toast.error(message);
    } finally {
      setIsBannerUploading(false);
    }
  };

  const handlePasscodeVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasscodeError("");
    setIsVerifying(true);

    try {
      const response = await fetch(`/api/polls/${shareId}/passcode/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
        credentials: "include",
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        setPasscodeError(error.error || "合言葉の確認に失敗しました");
        return;
      }

      queryClient.invalidateQueries({ queryKey: getGetPollQueryKey(shareId) });
      setPasscode("");
    } catch (error) {
      setPasscodeError("合言葉の確認に失敗しました");
    } finally {
      setIsVerifying(false);
    }
  };

  const handlePasscodeSet = async () => {
    if (!poll || !newPasscode.trim()) return;
    setPasscodeSettingError("");

    try {
      const response = await fetch(`/api/polls/${poll.shareId}/passcode`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode: newPasscode }),
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        setPasscodeSettingError(error.error || "設定に失敗しました");
        return;
      }

      toast.success("合言葉を設定しました");
      setShowPasscodeSettings(false);
      setNewPasscode("");
      queryClient.invalidateQueries({ queryKey: getGetPollQueryKey(shareId) });
    } catch (error) {
      setPasscodeSettingError("設定に失敗しました");
    }
  };

  const handlePasscodeRemove = async () => {
    if (!poll) return;
    if (!confirm("合言葉を外すと、リンクを知っている人は誰でも見られるようになります。本当に外しますか？")) {
      return;
    }

    try {
      const response = await fetch(`/api/polls/${poll.shareId}/passcode`, {
        method: "DELETE",
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        toast.error(error.error || "削除に失敗しました");
        return;
      }

      toast.success("合言葉を削除しました");
      setShowPasscodeSettings(false);
      queryClient.invalidateQueries({ queryKey: getGetPollQueryKey(shareId) });
    } catch (error) {
      toast.error("削除に失敗しました");
    }
  };

  const handleDownloadCSV = async () => {
    if (!poll) return;
    setIsDownloadingCSV(true);
    try {
      const response = await fetch(`/api/polls/${poll.shareId}/responses.csv`, {
        credentials: "include",
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || "ダウンロードに失敗しました");
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;

      const contentDisposition = response.headers.get("content-disposition");
      let filename = `hidori-responses-${poll.shareId}.csv`;
      if (contentDisposition) {
        const match = contentDisposition.match(/filename="(.+)"/);
        if (match) filename = match[1];
      }

      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);

      toast.success("CSVをダウンロードしました");
    } catch (error) {
      const message = error instanceof Error ? error.message : "ダウンロードに失敗しました";
      toast.error(message);
    } finally {
      setIsDownloadingCSV(false);
    }
  };

  const handleBannerDelete = async () => {
    if (!poll) return;
    setIsBannerUploading(true);
    try {
      const response = await fetch(`/api/polls/${poll.shareId}/banner`, {
        method: "DELETE",
      });
      
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || "削除に失敗しました");
      }
      
      setBannerUrl(null);
      toast.success("バナー画像を削除しました");
      setShowBannerEdit(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "削除に失敗しました";
      toast.error(message);
    } finally {
      setIsBannerUploading(false);
    }
  };

  const editResponse = (responseId: number) => {
    if (!poll || poll.isClosed || createResponse.isPending) return;
    const response = poll.responses.find((item) => item.id === responseId);
    if (!response) return;
    if (formState.isDirty && !window.confirm("入力中の内容を破棄して、この回答を読み込みますか？")) return;
    setEditingResponse({
      id: response.id,
      name: response.name,
      candidateIds: poll.candidates.map((candidate) => candidate.id),
    });
    reset({
      name: response.name,
      // Added dates stay unanswered until the respondent chooses an answer.
      answers: poll.candidates.map((_, index) => response.answers[index]),
      comment: response.comment ?? "",
    });
    responseFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    responseHeadingRef.current?.focus({ preventScroll: true });
  };

  const cancelResponseEdit = () => {
    if (!poll) return;
    if (formState.isDirty && !window.confirm("回答の変更を取り消しますか？")) return;
    setEditingResponse(null);
    reset({ name: "", answers: poll.candidates.map(() => "yes"), comment: "" });
  };

  const [copiedUrl, setCopiedUrl] = useState<"share" | "admin" | "invitation" | "confirmed" | null>(null);
  const shareUrl = window.location.origin + window.location.pathname;
  const adminUrl = `${shareUrl}?admin=${encodeURIComponent(adminKey)}`;

  const copyToClipboard = async (url: string, kind: "share" | "admin") => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(kind);
      toast.success("URLをコピーしました");
      setTimeout(() => setCopiedUrl(null), 2000);
    } catch {
      toast.error("コピーに失敗しました");
    }
  };

  const copyInvitationText = async () => {
    if (!poll) return;
    try {
      const candidateLines = poll.candidates.map((c) => `・${c.label}`).join("\n");
      const deadlineText = poll.deadline ? `（回答締切: ${formatDateTime(poll.deadline)}）\n\n` : "\n";
      const invitationText = [
        `【日程調整】${poll.title}`,
        poll.note ? poll.note : "",
        "",
        "▼ 候補日時",
        candidateLines,
        deadlineText,
        "▼ こちらのURLから○△×をご入力ください（ログイン不要）",
        shareUrl,
      ].filter((line) => line !== null).join("\n");
      
      await navigator.clipboard.writeText(invitationText);
      setCopiedUrl("invitation");
      toast.success("案内文と候補日をコピーしました");
      setTimeout(() => setCopiedUrl(null), 2000);
    } catch {
      toast.error("コピーに失敗しました");
    }
  };

  const copyConfirmedText = async () => {
    if (!poll || !confirmedCandidate) return;
    try {
      const confirmedText = [
        `【開催日確定】${poll.title}`,
        `日時: ${confirmedCandidate.label}`,
        `詳細・出欠表: ${shareUrl}`,
      ].join("\n");
      
      await navigator.clipboard.writeText(confirmedText);
      setCopiedUrl("confirmed");
      toast.success("確定日時をコピーしました");
      setTimeout(() => setCopiedUrl(null), 2000);
    } catch {
      toast.error("コピーに失敗しました");
    }
  };

  const confirmCandidate = (candidateId: number, label: string) => {
    if (!poll || !isAdmin) return;
    const confirmed = window.confirm(
      `「${label}」を開催日に確定しますか？\n確定すると回答受付は締め切られ、元に戻せません。`,
    );
    if (!confirmed) return;

    confirmPoll.mutate(
      {
        shareId: poll.shareId,
        data: { candidateId },
      },
      {
        onSuccess: (confirmedPoll) => {
          queryClient.setQueryData(getGetPollQueryKey(poll.shareId), confirmedPoll);
          queryClient.invalidateQueries({ queryKey: getListOrganizerPollsQueryKey() });
          toast.success("開催日を確定し、回答受付を締め切りました");
          window.scrollTo({ top: 0, behavior: "smooth" });
        },
        onError: (error) => {
          queryClient.invalidateQueries({ queryKey: getGetPollQueryKey(poll.shareId) });
          if (needsGoogleCalendarReconnect(error)) {
            toast.error(
              "開催日は確定しました。Googleカレンダーを再接続してから「確認・再同期」を押してください。",
            );
            return;
          }
          toast.error(
            "開催日の確定状態を再確認してください。Googleカレンダー同期に失敗した場合は、確定後の「確認・再同期」から再試行できます。",
          );
        },
      },
    );
  };

  const onSubmit = (data: ResponseFormValues) => {
    if (!poll) return;
    if (poll.isClosed || deadlinePassed) {
      toast.error("このイベントの回答受付は終了しています。");
      return;
    }
    if (editingResponse && (
      editingResponse.candidateIds.length !== poll.candidates.length ||
      editingResponse.candidateIds.some((id, index) => id !== poll.candidates[index].id)
    )) {
      toast.error("候補日が更新されています。「回答を変更」から最新の候補日を読み込み直してください。");
      return;
    }
    
    createResponse.mutate({
      shareId: poll.shareId,
      data: {
        name: editingResponse?.name ?? data.name,
        answers: data.answers as PollResponseInputAnswersItem[],
        comment: data.comment || undefined,
      }
    }, {
      onSuccess: () => {
        toast.success(editingResponse ? "回答を更新しました" : "回答を送信しました");
        setEditingResponse(null);
        queryClient.invalidateQueries({ queryKey: getGetPollQueryKey(poll.shareId) });
        queryClient.invalidateQueries({ queryKey: getListOrganizerPollsQueryKey() });
        // Scroll to top of table
        window.scrollTo({ top: 0, behavior: 'smooth' });
        // Reset form for potential next entry but keep dirty state tracked
        reset({
          name: "",
          answers: poll.candidates.map(() => "yes"),
          comment: ""
        });
      },
      onError: (error) => {
        const message = (error as { data?: { error?: string } }).data?.error;
        toast.error(message ?? "送信に失敗しました。もう一度お試しください。");
      }
    });
  };

  if (!isUserLoaded || isLoading) {
    return (
      <Layout>
        <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
          <Loader2 className="h-8 w-8 animate-spin mb-4 text-primary/50" />
          <p className="animate-pulse">読み込み中...</p>
        </div>
      </Layout>
    );
  }

  if (error) {
    // The api-client throws an ApiError: HTTP status in `status`, parsed JSON body in `data`.
    const apiError = error as { status?: number; data?: { code?: string } | null };
    if (apiError.status === 401) {
      if (apiError.data?.code === "PASSCODE_REQUIRED") {
        return (
          <Layout>
            <div className="max-w-md mx-auto py-20">
              <div className="bg-primary/5 border border-primary/20 rounded-lg p-8">
                <div className="inline-flex h-16 w-16 items-center justify-center rounded-full bg-primary/10 mb-4">
                  <LockKeyhole className="h-8 w-8 text-primary" />
                </div>
                <h1 className="text-xl font-bold mb-2">この出欠表は合言葉で保護されています</h1>
                <p className="text-muted-foreground mb-6">主催者から伝えられた合言葉を入力してください。</p>
                
                <form onSubmit={handlePasscodeVerify} className="space-y-4">
                  <div>
                    <Label htmlFor="passcode">合言葉</Label>
                    <div className="flex gap-2">
                      <Input
                        id="passcode"
                        type={showPasscode ? "text" : "password"}
                        autoComplete="off"
                        value={passcode}
                        onChange={(e) => setPasscode(e.target.value)}
                        placeholder="合言葉を入力"
                        disabled={isVerifying}
                        autoFocus
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="shrink-0"
                        onClick={() => setShowPasscode((v) => !v)}
                        aria-label={showPasscode ? "合言葉を隠す" : "合言葉を表示する"}
                      >
                        {showPasscode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </Button>
                    </div>
                  </div>
                  {passcodeError && (
                    <p className="text-sm text-destructive">{passcodeError}</p>
                  )}
                  <Button type="submit" className="w-full" disabled={isVerifying || !passcode.trim()}>
                    {isVerifying ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                    開く
                  </Button>
                </form>
              </div>
            </div>
          </Layout>
        );
      }
    }
    
    return (
      <Layout>
        <div className="text-center py-20">
          <div className="bg-destructive/10 text-destructive inline-flex h-16 w-16 items-center justify-center rounded-full mb-4">
            <span className="text-2xl font-bold">!</span>
          </div>
          <h1 className="text-xl font-bold mb-2">出欠表が見つかりません</h1>
          <p className="text-muted-foreground">URLが間違っているか、削除された可能性があります。</p>
          <Button variant="outline" className="mt-8" onClick={() => window.location.href = '/'}>
            トップページへ
          </Button>
        </div>
      </Layout>
    );
  }
  
  if (!poll) {
    return (
      <Layout>
        <div className="text-center py-20">
          <div className="bg-destructive/10 text-destructive inline-flex h-16 w-16 items-center justify-center rounded-full mb-4">
            <span className="text-2xl font-bold">!</span>
          </div>
          <h1 className="text-xl font-bold mb-2">出欠表が見つかりません</h1>
          <p className="text-muted-foreground">URLが間違っているか、削除された可能性があります。</p>
          <Button variant="outline" className="mt-8" onClick={() => window.location.href = '/'}>
            トップページへ
          </Button>
        </div>
      </Layout>
    );
  }

  const confirmedCandidate = poll.candidates.find(
    (candidate) => candidate.id === poll.confirmedCandidateId,
  );
  const participantCalendar = confirmedCandidate
    ? buildParticipantCalendarLinks({
        shareId: poll.shareId,
        title: poll.title,
        shareUrl,
        label: confirmedCandidate.label,
        start: confirmedCandidate.start,
        end: confirmedCandidate.end,
        referenceDate: poll.createdAt,
      })
    : null;

  return (
    <Layout>
      {isAdmin && (
        <div className="mb-10 p-6 bg-primary/5 border border-primary/20 rounded-lg animate-in fade-in slide-in-from-top-4">
          <h2 className="text-primary font-bold mb-2 flex items-center gap-2">
            {isNewlyCreated && (
              <span className="bg-primary text-primary-foreground text-xs px-2 py-0.5 rounded-full">完了</span>
            )}
            {isNewlyCreated ? "出欠表を作成しました！" : "参加者向け共有リンク"}
          </h2>
          <p className="text-sm text-foreground/80 mb-4">
            このURLをコピーして、参加者に共有してください。
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <Input 
              readOnly 
              value={shareUrl} 
              className="bg-background/50 font-mono text-xs sm:text-sm"
              onClick={(e) => e.currentTarget.select()}
            />
            <Button onClick={() => copyToClipboard(shareUrl, "share")} variant="default" className="shrink-0 group">
              {copiedUrl === "share" ? <Check className="h-4 w-4 mr-2" /> : <Copy className="h-4 w-4 mr-2 group-hover:scale-110 transition-transform" />}
              {copiedUrl === "share" ? "コピーしました" : "共有URLをコピー"}
            </Button>
          </div>
          {!poll.isClosed && (
            <div className="mt-4 pt-4 border-t border-primary/15">
              <p className="text-sm font-medium text-foreground mb-3">
                Slack・チャット用テキスト
              </p>
              <Button 
                onClick={copyInvitationText} 
                variant="outline" 
                size="sm"
                className="w-full sm:w-auto"
              >
                {copiedUrl === "invitation" ? <Check className="h-4 w-4 mr-2" /> : <Copy className="h-4 w-4 mr-2" />}
                {copiedUrl === "invitation" ? "コピーしました" : "案内文と候補日をコピー"}
              </Button>
            </div>
          )}
          {poll.canManage && (
          <div className="mt-5 pt-5 border-t border-primary/15">
            <p className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
              <LockKeyhole className="h-4 w-4 text-primary" />
              合言葉の設定
            </p>
            <p className="text-xs text-muted-foreground mb-3">
              {poll.hasPasscode ? "この出欠表は合言葉で保護されています。" : "合言葉を設定すると、知っている人だけが見られるようになります。"}
            </p>
            {showPasscodeSettings ? (
              <div className="space-y-3">
                <div>
                  <Label htmlFor="new-passcode">新しい合言葉（4〜32文字）</Label>
                  <div className="flex gap-2">
                    <Input
                      id="new-passcode"
                      type={showNewPasscode ? "text" : "password"}
                      autoComplete="new-password"
                      value={newPasscode}
                      onChange={(e) => setNewPasscode(e.target.value)}
                      placeholder="合言葉を入力"
                      maxLength={32}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="shrink-0"
                      onClick={() => setShowNewPasscode((v) => !v)}
                      aria-label={showNewPasscode ? "合言葉を隠す" : "合言葉を表示する"}
                    >
                      {showNewPasscode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </Button>
                  </div>
                </div>
                {passcodeSettingError && (
                  <p className="text-sm text-destructive">{passcodeSettingError}</p>
                )}
                <div className="flex gap-2">
                  <Button onClick={handlePasscodeSet} size="sm" disabled={!newPasscode.trim() || newPasscode.trim().length < 4}>
                    {poll.hasPasscode ? "変更する" : "設定する"}
                  </Button>
                  <Button onClick={() => { setShowPasscodeSettings(false); setNewPasscode(""); setPasscodeSettingError(""); }} variant="outline" size="sm">
                    キャンセル
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button onClick={() => setShowPasscodeSettings(true)} variant="outline" size="sm">
                  {poll.hasPasscode ? "合言葉を変更" : "合言葉を付ける"}
                </Button>
                {poll.hasPasscode && (
                  <Button onClick={handlePasscodeRemove} variant="outline" size="sm">
                    合言葉を外す
                  </Button>
                )}
              </div>
            )}
          </div>
          )}
          {adminKey && (
          <div className="mt-5 pt-5 border-t border-primary/15">
            <p className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
              <LockKeyhole className="h-4 w-4 text-primary" />
              主催者専用の管理URL
            </p>
            <p className="text-xs text-muted-foreground mb-3">
              開催日の確定に必要です。参加者には共有せず、大切に保存してください。
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <Input
                readOnly
                value={adminUrl}
                className="bg-background/50 font-mono text-xs sm:text-sm"
                onClick={(event) => event.currentTarget.select()}
              />
              <Button onClick={() => copyToClipboard(adminUrl, "admin")} variant="outline" className="shrink-0">
                {copiedUrl === "admin" ? <Check className="h-4 w-4 mr-2" /> : <Copy className="h-4 w-4 mr-2" />}
                {copiedUrl === "admin" ? "コピーしました" : "管理URLをコピー"}
              </Button>
            </div>
          </div>
          )}
        </div>
      )}

      <div className="space-y-8 animate-in fade-in duration-700">
        {/* Banner Image */}
        <div className="space-y-4">
          {isAdmin && showBannerEdit ? (
            <div className="rounded-lg border border-primary/20 bg-card p-6">
              <BannerUpload
                pollTitle={poll.title}
                currentBannerUrl={bannerUrl || undefined}
                onUpload={handleBannerUpload}
                onDelete={handleBannerDelete}
                isUploading={isBannerUploading}
              />
              <div className="mt-4 flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBannerEdit(false)}
                  disabled={isBannerUploading}
                >
                  キャンセル
                </Button>
              </div>
            </div>
          ) : (
            <div className="relative group">
              <BannerImage 
                src={bannerUrl || "/default-banner.svg"} 
                alt={poll.title}
              />
              {isAdmin && (
                <div className="absolute top-2 right-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setShowBannerEdit(true)}
                    className="sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 transition-opacity"
                  >
                    <Pencil className="mr-2 h-4 w-4" />
                    バナーを編集
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Header Section */}
        <div className="space-y-4">
          <h1 className="text-2xl sm:text-3xl font-serif font-bold text-foreground leading-tight">
            {poll.title}
          </h1>
          {poll.note && (
            <div className="p-4 bg-muted/30 rounded-md border border-border/40 text-sm whitespace-pre-wrap leading-relaxed text-foreground/80">
              <Linkify text={poll.note} />
            </div>
          )}
          {poll.deadline && !poll.isClosed && (
            <div className="inline-flex items-center gap-2 rounded-md border border-primary/25 bg-primary/10 px-3 py-2 text-sm text-primary">
              <Calendar className="h-4 w-4" />
              回答締切: {formatDateTime(poll.deadline)}
            </div>
          )}
        </div>

        {poll.isClosed && confirmedCandidate && (
          <div className="rounded-lg border border-primary/30 bg-primary/5 p-6 sm:p-8">
            <div className="flex items-start gap-4">
              <div className="rounded-full bg-primary text-primary-foreground p-2.5 shrink-0">
                <Calendar className="h-5 w-5" />
              </div>
              <div className="flex-1">
                <p className="text-sm font-medium text-primary mb-1">開催日が確定しました</p>
                <h2 className="text-xl sm:text-2xl font-serif font-bold text-foreground">
                  {confirmedCandidate.label}
                </h2>
                <p className="text-sm text-muted-foreground mt-2">回答受付は終了しています。</p>
                {(() => {
                  const confirmedCandidateIndex = poll.candidates.findIndex(c => c.id === poll.confirmedCandidateId);
                  if (confirmedCandidateIndex === -1) return null;
                  const yesResponses = poll.responses.filter(r => r.answers[confirmedCandidateIndex] === "yes");
                  const maybeCount = poll.responses.filter(r => r.answers[confirmedCandidateIndex] === "maybe").length;
                  const noCount = poll.responses.filter(r => r.answers[confirmedCandidateIndex] === "no").length;
                  return poll.responses.length === 0 ? (
                    <p className="text-sm text-muted-foreground mt-3">回答はありません</p>
                  ) : (
                    <div className="mt-3 text-sm text-foreground/80">
                      <p className="font-medium">○ {yesResponses.length}人・△ {maybeCount}人・× {noCount}人</p>
                      {yesResponses.length > 0 && (
                        <p className="mt-1 text-muted-foreground">
                          参加予定: {yesResponses.map(r => r.name).join("、")}
                        </p>
                      )}
                    </div>
                  );
                })()}
                <div className="mt-4 flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap">
                  <Button 
                    onClick={copyConfirmedText} 
                    variant="outline" 
                    size="sm"
                  >
                    {copiedUrl === "confirmed" ? <Check className="h-4 w-4 mr-2" /> : <Copy className="h-4 w-4 mr-2" />}
                    {copiedUrl === "confirmed" ? "コピーしました" : "確定日時をコピー"}
                  </Button>
                  {participantCalendar && (
                    <>
                      <Button variant="outline" size="sm" className="h-auto whitespace-normal" asChild>
                        <a
                          href={participantCalendar.googleUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid="link-add-google-calendar"
                        >
                          <Calendar className="mr-2 h-4 w-4 shrink-0" />
                          Googleカレンダーに追加
                        </a>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-auto whitespace-normal"
                        data-testid="button-download-ics"
                        onClick={() => downloadTextFile(
                          participantCalendar.filename,
                          participantCalendar.ics,
                          "text/calendar;charset=utf-8",
                        )}
                      >
                        <Download className="mr-2 h-4 w-4 shrink-0" />
                        .icsをダウンロード（iPhone・Outlook）
                      </Button>
                    </>
                  )}
                </div>
                {isAdmin && confirmedCandidate.start && confirmedCandidate.end && (
                  <div className="mt-4 border-t border-primary/20 pt-4">
                    <CalendarConnection />
                    {calendarEventLink ? (
                      <Button type="button" variant="outline" size="sm" onClick={() => window.open(calendarEventLink, "_blank")}>
                        <Check className="mr-2 h-4 w-4" /> Googleカレンダーに登録済み
                      </Button>
                    ) : <Button
                      type="button"
                      variant="default"
                      size="sm"
                      className="font-bold"
                      disabled={createCalendarEvent.isPending}
                      onClick={() => {
                        createCalendarEvent.mutate({
                          data: {
                            shareId: poll.shareId,
                          }
                        }, {
                          onSuccess: (res) => {
                            toast.success("Googleカレンダーの予定を確認しました");
                            setCalendarEventLink(res.htmlLink);
                            if (res.htmlLink) {
                              window.open(res.htmlLink, "_blank");
                            }
                          },
                          onError: (error) => {
                            if (needsGoogleCalendarReconnect(error)) {
                              toast.error(
                                "Googleカレンダーの権限が切れています。再接続してからもう一度お試しください。",
                              );
                              return;
                            }
                            toast.error("Googleカレンダーへの追加に失敗しました");
                          }
                        });
                      }}
                    >
                      {createCalendarEvent.isPending ? (
                        <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> 登録中...</>
                      ) : (
                        <><Calendar className="mr-2 h-4 w-4" /> Googleカレンダーを確認・再同期</>
                      )}
                    </Button>}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Matrix Section */}
        <div className="bg-card rounded-lg border border-border/80 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left whitespace-nowrap">
              <thead>
                <tr className="border-b border-border bg-muted/20">
                  <th className="p-4 font-medium text-muted-foreground sticky left-0 bg-card z-10 shadow-[1px_0_0_0_var(--color-border)] min-w-[120px]">
                    <div className="flex items-center gap-1.5">
                      <Users className="h-4 w-4" />
                      参加者
                    </div>
                  </th>
                  {poll.candidates.filter(c => poll.confirmedCandidateId == null || c.id === poll.confirmedCandidateId).map(c => {
                    const isConfirmed = poll.confirmedCandidateId === c.id;
                    return (
                    <th key={c.id} className="p-4 font-medium text-center min-w-[100px] border-l border-border/40">
                      <div className="flex flex-col items-center justify-center text-foreground">
                        {c.label.split(' ').map((part, i) => (
                          <span key={i}>{part}</span>
                        ))}
                        {isConfirmed && poll.isClosed && (
                          <span className="mt-1.5 inline-flex items-center rounded-full bg-primary px-2 py-0.5 text-xs font-bold text-primary-foreground">
                            確定
                          </span>
                        )}
                      </div>
                    </th>
                  )})}
                </tr>
              </thead>
              <tbody>
                {/* Summary Row */}
                <tr className="border-b border-border bg-muted/10">
                  <td className="p-4 text-xs font-medium sticky left-0 bg-card z-10 shadow-[1px_0_0_0_var(--color-border)]">
                    <span className="bg-background px-2 py-1 rounded-md border border-border/50 text-foreground/80">
                      {poll.responses.length}人 回答済
                    </span>
                  </td>
                  {poll.candidates.filter(c => poll.confirmedCandidateId == null || c.id === poll.confirmedCandidateId).map(c => (
                    <td key={c.id} className="p-4 text-center border-l border-border/40">
                      <div className="flex flex-col items-center gap-1">
                        <span className={cn(
                          "font-bold text-lg",
                          c.yesCount > 0 ? "text-primary" : "text-muted-foreground/30"
                        )}>
                          {c.yesCount > 0 ? c.yesCount : '-'}
                        </span>
                        <span className="text-[10px] text-muted-foreground">○の数</span>
                      </div>
                    </td>
                  ))}
                </tr>

                {/* Responses */}
                {poll.responses.map(r => (
                  <tr key={r.id} className="border-b border-border/30 last:border-0 hover:bg-muted/10 transition-colors">
                    <td className="p-4 sticky left-0 bg-card z-10 shadow-[1px_0_0_0_var(--color-border)] align-top">
                      <div className="flex flex-col gap-1">
                        <span className="font-medium text-foreground">{r.name}</span>
                        {r.comment && (
                          <span 
                            className="text-xs text-muted-foreground/80 whitespace-normal break-words max-w-[140px] leading-relaxed" 
                            title={r.comment}
                          >
                            {r.comment}
                          </span>
                        )}
                        {!poll.isClosed && (
                          <Button type="button" variant="ghost" size="sm"
                            className="h-auto justify-start self-start px-0 py-1 text-xs text-primary"
                            onClick={() => editResponse(r.id)}
                            disabled={createResponse.isPending}
                            aria-label={`${r.name}さんの回答を変更`}
                            data-testid={`button-edit-response-${r.id}`}>
                            <Pencil className="mr-1 h-3 w-3" />
                            回答を変更
                          </Button>
                        )}
                      </div>
                    </td>
                    {poll.candidates.filter(c => poll.confirmedCandidateId == null || c.id === poll.confirmedCandidateId).map((c, displayIndex) => {
                      const originalIndex = poll.candidates.findIndex(candidate => candidate.id === c.id);
                      const ans = r.answers[originalIndex];
                      return (
                        <td key={c.id} className="p-4 text-center border-l border-border/40 align-middle">
                          <AnswerSymbol answer={ans} />
                        </td>
                      );
                    })}
                  </tr>
                ))}

                {poll.responses.length === 0 && (
                  <tr>
                    <td colSpan={(poll.confirmedCandidateId == null ? poll.candidates.length : 1) + 1} className="p-12 text-center text-muted-foreground/60 font-medium">
                      まだ回答がありません
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* CSV Download Button */}
          {poll.canManage && poll.isClosed && (
            <div className="mt-4 flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="default"
                onClick={handleDownloadCSV}
                disabled={isDownloadingCSV}
                className="gap-2"
              >
                {isDownloadingCSV ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                回答をCSVでダウンロード
              </Button>
            </div>
          )}
        </div>

        {/* Input Form Section */}
        {!poll.isClosed && (
        <div className="bg-card rounded-lg border border-border/80 shadow-sm overflow-hidden mt-8">
          <div className="p-6 border-b border-border/40 bg-muted/10">
            <h2 ref={responseHeadingRef} tabIndex={-1} className="text-lg font-serif font-bold flex items-center gap-2 outline-none">
              <Calendar className="h-5 w-5 text-primary" />
              {editingResponse ? `${editingResponse.name}さんの回答を変更` : "出欠を入力する"}
            </h2>
          </div>
          <form ref={responseFormRef} onSubmit={handleSubmit(onSubmit)} className="scroll-mt-20 p-6 sm:p-8 space-y-8">
            <p className="text-sm leading-relaxed text-muted-foreground">
              {editingResponse
                ? "入力済みの○・△・×とコメントを読み込みました。変更して保存すると、元の回答を更新します。"
                : "入力済みの自分の予定を変える場合は、上の表の自分の名前にある「回答を変更」を押してください。"}
            </p>
            <div className="space-y-2">
              <Label htmlFor="name" className="text-base">お名前</Label>
              <Input 
                id="name" 
                placeholder="例: 山田 太郎" 
                className="text-base py-5 max-w-sm bg-background/50 focus:bg-background"
                {...register("name")} 
                readOnly={!!editingResponse}
                enterKeyHint="next"
                // Enterで送信しない。SafariはIMEの変換確定のEnterでも keydown が isComposing=false で
                // 届き、○△×が初期値のまま回答が送信されて名前欄が空になるため。送信は「回答する」ボタンのみ。
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.preventDefault();
                }}
                data-testid="input-response-name"
              />
              {editingResponse && <p className="text-xs text-muted-foreground">元の回答を更新するため、名前は固定されています。</p>}
              {formState.errors.name && <p className="text-sm text-destructive mt-1">{formState.errors.name.message}</p>}
            </div>

            {formState.errors.answers && (
              <p className="text-sm text-destructive" role="alert">
                追加された候補日も含め、すべての候補日に○・△・×のいずれかを選んでください。
              </p>
            )}
            <div className="space-y-0 rounded-md border border-border/50 overflow-hidden divide-y divide-border/50">
              {poll.candidates.map((c, i) => (
                <div key={c.id} className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-background/30 hover:bg-muted/20 transition-colors gap-4">
                  <div className="font-medium text-foreground">{c.label}</div>
                  <Controller
                    control={control}
                    name={`answers.${i}`}
                    render={({ field }) => (
                      <div className="flex bg-muted/40 p-1 rounded-md border border-border/60 shrink-0">
                        <label className="flex-1 sm:flex-none cursor-pointer relative group">
                          <input aria-label={`${c.label}：○`} disabled={poll.isClosed || deadlinePassed || createResponse.isPending} type="radio" className="sr-only" value="yes" checked={field.value === "yes"} onChange={() => field.onChange("yes")} />
                          <div className={cn(
                            "px-5 py-2 rounded text-center text-sm font-bold transition-all",
                            field.value === "yes" 
                              ? "bg-background shadow-sm text-primary ring-1 ring-border" 
                              : "text-muted-foreground group-hover:text-foreground group-hover:bg-background/50"
                          )}>○</div>
                        </label>
                        <label className="flex-1 sm:flex-none cursor-pointer relative group">
                          <input aria-label={`${c.label}：△`} disabled={poll.isClosed || deadlinePassed || createResponse.isPending} type="radio" className="sr-only" value="maybe" checked={field.value === "maybe"} onChange={() => field.onChange("maybe")} />
                          <div className={cn(
                            "px-5 py-2 rounded text-center text-sm font-bold transition-all",
                            field.value === "maybe" 
                              ? "bg-background shadow-sm text-primary/70 ring-1 ring-border" 
                              : "text-muted-foreground group-hover:text-foreground group-hover:bg-background/50"
                          )}>△</div>
                        </label>
                        <label className="flex-1 sm:flex-none cursor-pointer relative group">
                          <input aria-label={`${c.label}：×`} disabled={poll.isClosed || deadlinePassed || createResponse.isPending} type="radio" className="sr-only" value="no" checked={field.value === "no"} onChange={() => field.onChange("no")} />
                          <div className={cn(
                            "px-5 py-2 rounded text-center text-sm font-bold transition-all",
                            field.value === "no" 
                              ? "bg-background shadow-sm text-muted-foreground ring-1 ring-border" 
                              : "text-muted-foreground group-hover:text-foreground group-hover:bg-background/50"
                          )}>×</div>
                        </label>
                      </div>
                    )}
                  />
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <Label htmlFor="comment" className="text-base flex items-center gap-2">
                コメント <span className="text-xs text-muted-foreground font-normal bg-muted px-2 py-0.5 rounded-full">任意</span>
              </Label>
              <Textarea 
                id="comment" 
                placeholder="例: 24日なら少し遅れて参加になります。" 
                className="resize-y min-h-[80px] text-base bg-background/50 focus:bg-background"
                {...register("comment")} 
              />
              {formState.errors.comment && <p className="text-sm text-destructive mt-1">{formState.errors.comment.message}</p>}
            </div>

            <div className="flex flex-col gap-3 pt-2 sm:flex-row">
              <Button 
                type="submit" 
                size="lg" 
                className="w-full sm:w-auto font-bold text-base px-10 py-6 h-auto transition-transform active:scale-95"
                disabled={createResponse.isPending || poll.isClosed || deadlinePassed}
                data-testid="button-save-response"
              >
                {createResponse.isPending ? (
                  <><Loader2 className="mr-2 h-5 w-5 animate-spin" /> 送信中...</>
                ) : (
                  <>{editingResponse ? "変更を保存する" : "入力する"} <ArrowRight className="ml-2 h-5 w-5 opacity-70" /></>
                )}
              </Button>
              {editingResponse && (
                <Button type="button" variant="outline" size="lg" onClick={cancelResponseEdit}
                  disabled={createResponse.isPending} className="h-auto py-6" data-testid="button-cancel-response-edit">
                  変更を取り消す
                </Button>
              )}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground/80" data-testid="text-feedback-note">
              操作や機能で気になることがあれば、
              <Link
                href="/feature-request"
                className="underline underline-offset-2 transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                追加機能リクエスト
              </Link>
              からお知らせください。
            </p>
          </form>
        </div>
        )}

        {isAdmin && !poll.isClosed && (
          <section className="mt-8 overflow-hidden rounded-lg border border-primary/25 bg-card shadow-sm">
            <div className="flex flex-col gap-4 border-b border-border/60 bg-primary/5 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
              <div>
                <h2 className="font-serif text-lg font-bold flex items-center gap-2">
                  <LockKeyhole className="h-4 w-4 text-primary" />
                  主催者メニュー
                </h2>
                <p className="text-sm text-muted-foreground mt-1">
                  内容を編集するか、開催日を選んで回答受付を締め切れます。
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                className="shrink-0"
                onClick={() => setLocation(`/p/${poll.shareId}/edit`)}
                data-testid="button-edit-poll"
              >
                <Pencil className="mr-2 h-4 w-4" />
                日程を編集
              </Button>
            </div>
            <div className="grid gap-3 p-5 sm:grid-cols-2 sm:p-6">
              {poll.candidates.map((candidate) => (
                <Button
                  key={candidate.id}
                  type="button"
                  variant="outline"
                  className="h-auto min-h-12 justify-between gap-4 whitespace-normal text-left"
                  disabled={confirmPoll.isPending}
                  onClick={() => confirmCandidate(candidate.id, candidate.label)}
                >
                  <span>{candidate.label}</span>
                  {confirmPoll.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                  ) : (
                    <span className="text-xs text-primary shrink-0">確定する</span>
                  )}
                </Button>
              ))}
            </div>
          </section>
        )}
      </div>
    </Layout>
  );
}
