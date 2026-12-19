export type MealAmounts = {
  name: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
};

export type MealEntry = MealAmounts & {
  id: string;
  date: string;
  photoUrl?: string | null;
};

export type NewMealEntry = MealAmounts & {
  id: string;
  date: string;
  photoThumbnail?: string | null;
  imported?: boolean;
};
